package v3

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"thread_api/service/blob"
	"thread_api/service/database"
	"thread_api/service/vault"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt"
	"github.com/jmoiron/sqlx"
)

type blobFixture struct {
	calls          int
	uid, id, after string
	proof, body    []byte
	created        bool
	err            error
}

func (s *blobFixture) seen(uid string, proof []byte) error {
	s.calls++
	s.uid = uid
	s.proof = proof
	return s.err
}
func (s *blobFixture) Put(_ context.Context, uid string, proof []byte, id string, body io.Reader) (blob.Info, bool, error) {
	s.id = id
	s.body, _ = io.ReadAll(body)
	return blob.Info{ID: id, Size: int64(len(s.body)), CreatedAt: 1}, s.created, s.seen(uid, proof)
}
func (s *blobFixture) Get(_ context.Context, uid string, proof []byte, id string) (io.ReadCloser, blob.Info, error) {
	s.id = id
	if err := s.seen(uid, proof); err != nil {
		return nil, blob.Info{}, err
	}
	return io.NopCloser(strings.NewReader("CIPHERTEXT")), blob.Info{ID: id, Size: 10, CreatedAt: 1}, nil
}
func (s *blobFixture) Delete(_ context.Context, uid string, proof []byte, id string) error {
	s.id = id
	return s.seen(uid, proof)
}
func (s *blobFixture) List(_ context.Context, uid string, proof []byte, after string) (blob.Page, error) {
	s.after = after
	return blob.Page{Blobs: []blob.Info{{ID: "a", Size: 1, CreatedAt: 2}}, Next: "a"}, s.seen(uid, proof)
}
func (s *blobFixture) Usage(_ context.Context, uid string, proof []byte) (blob.Usage, error) {
	return blob.Usage{Used: 3, Limit: 4, Count: 1}, s.seen(uid, proof)
}

func TestBlobHTTPBoundary(t *testing.T) {
	gin.SetMode(gin.TestMode)
	secret := []byte(strings.Repeat("s", 32))
	token, _ := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{"uid": "fixture-user", "admin": false, "authorized": true, "exp": time.Now().Unix() + 60}).SignedString(secret)
	id := strings.Repeat("ab", 16)
	signedProof := []byte("SIGNED-PROOF-1") // length not a multiple of 3: padded base64
	header := base64.StdEncoding.EncodeToString(signedProof)
	serve := func(s *blobFixture, method, path, media, proof string, body io.Reader, auth bool) *httptest.ResponseRecorder {
		r := gin.New()
		RegisterBlobs(r, s, secret)
		req := httptest.NewRequest(method, path, body)
		if media != "" {
			req.Header.Set("Content-Type", media)
		}
		if proof != "" {
			req.Header.Set(BlobProofHeader, proof)
		}
		if auth {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: missing no-store", method, path)
		}
		return w
	}
	code := func(w *httptest.ResponseRecorder) string {
		body := w.Body.String()
		if i := strings.Index(body, `"code":"`); i >= 0 {
			body = body[i+8:]
			return body[:strings.Index(body, `"`)]
		}
		return ""
	}

	// Upload: new and repeated uploads, the account comes only from the token.
	for _, created := range []bool{true, false} {
		s := &blobFixture{created: created}
		w := serve(s, "PUT", "/v3/blobs/"+id+"?accountId=other", "application/octet-stream", header, strings.NewReader("CIPHERTEXT"), true)
		want := 200
		if created {
			want = 201
		}
		if w.Code != want || s.uid != "fixture-user" || s.id != id || string(s.body) != "CIPHERTEXT" || !bytes.Equal(s.proof, signedProof) {
			t.Fatalf("upload status %d", w.Code)
		}
	}
	// Refused uploads never reach the store.
	for _, tc := range []struct {
		name, media, proof string
		body               io.Reader
		status             int
		code               string
	}{
		{"json body", "application/json", header, strings.NewReader("{}"), 415, "OCTET_STREAM_REQUIRED"},
		{"no type", "", header, strings.NewReader("x"), 415, "OCTET_STREAM_REQUIRED"},
		{"too large", "application/octet-stream", header, bytes.NewReader(make([]byte, blob.MaxBytes+1)), 413, "BLOB_TOO_LARGE"},
		{"no proof", "application/octet-stream", "", strings.NewReader("x"), 400, "INVALID_SIGNED_RECORD"},
		{"unpadded proof", "application/octet-stream", strings.TrimRight(header, "="), strings.NewReader("x"), 400, "INVALID_SIGNED_RECORD"},
		{"not base64", "application/octet-stream", "%%%", strings.NewReader("x"), 400, "INVALID_SIGNED_RECORD"},
		{"long proof", "application/octet-stream", strings.Repeat("A", 4100), strings.NewReader("x"), 400, "INVALID_SIGNED_RECORD"},
	} {
		s := &blobFixture{}
		w := serve(s, "PUT", "/v3/blobs/"+id, tc.media, tc.proof, tc.body, true)
		if w.Code != tc.status || code(w) != tc.code || s.calls != 0 {
			t.Fatalf("%s: status %d code %s", tc.name, w.Code, code(w))
		}
	}
	// A chunked body over the limit is cut off by the MaxBytesReader given to the store.
	s := &blobFixture{}
	req := httptest.NewRequest("PUT", "/v3/blobs/"+id, io.MultiReader(bytes.NewReader(make([]byte, blob.MaxBytes)), strings.NewReader("x")))
	req.ContentLength = -1
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set(BlobProofHeader, header)
	req.Header.Set("Authorization", "Bearer "+token)
	r := gin.New()
	RegisterBlobs(r, s, secret)
	r.ServeHTTP(httptest.NewRecorder(), req)
	if len(s.body) != blob.MaxBytes {
		t.Fatalf("store read %d bytes", len(s.body))
	}

	// Store errors map to fixed codes without private detail.
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{vault.ErrInvalid, 400, "INVALID_SIGNED_RECORD"},
		{vault.ErrForbidden, 403, "DEVICE_FORBIDDEN"},
		{vault.ErrInactive, 409, "E2EE_NOT_ACTIVE"},
		{vault.ErrConflict, 409, "MEMBERSHIP_CONFLICT"},
		{blob.ErrNotFound, 404, "BLOB_NOT_FOUND"},
		{blob.ErrConflict, 409, "BLOB_CONFLICT"},
		{blob.ErrTooLarge, 413, "BLOB_TOO_LARGE"},
		{blob.ErrQuota, 507, "STORAGE_QUOTA_EXCEEDED"},
		{errors.New("PRIVATE_DB_ERROR /var/blobs/" + id), 500, "BLOB_UNAVAILABLE"},
	} {
		for _, call := range []struct{ method, path, media string }{
			{"PUT", "/v3/blobs/" + id, "application/octet-stream"},
			{"GET", "/v3/blobs/" + id, ""},
			{"DELETE", "/v3/blobs/" + id, ""},
			{"GET", "/v3/blobs", ""},
			{"GET", "/v3/blobs/usage", ""},
		} {
			s := &blobFixture{err: tc.err}
			w := serve(s, call.method, call.path, call.media, header, strings.NewReader("x"), true)
			if w.Code != tc.status || code(w) != tc.code || strings.Contains(w.Body.String(), "PRIVATE") || strings.Contains(w.Body.String(), id) || s.calls != 1 {
				t.Fatalf("%s %s %v: status %d code %s", call.method, call.path, tc.err, w.Code, code(w))
			}
		}
	}

	// Download streams the ciphertext as an opaque file.
	s = &blobFixture{}
	w := serve(s, "GET", "/v3/blobs/"+id, "", header, nil, true)
	if w.Code != 200 || w.Body.String() != "CIPHERTEXT" || w.Header().Get("Content-Type") != "application/octet-stream" ||
		w.Header().Get("Content-Length") != "10" || w.Header().Get("X-Content-Type-Options") != "nosniff" || s.id != id {
		t.Fatalf("download status %d", w.Code)
	}
	s = &blobFixture{}
	if w = serve(s, "DELETE", "/v3/blobs/"+id, "", header, nil, true); w.Code != 204 || s.id != id {
		t.Fatalf("delete status %d", w.Code)
	}
	s = &blobFixture{}
	if w = serve(s, "GET", "/v3/blobs?after="+id, "", header, nil, true); w.Code != 200 || s.after != id || !strings.Contains(w.Body.String(), `"next":"a"`) {
		t.Fatalf("list status %d", w.Code)
	}
	s = &blobFixture{}
	if w = serve(s, "GET", "/v3/blobs/usage", "", header, nil, true); w.Code != 200 || s.id != "" || w.Body.String() != `{"used":3,"limit":4,"count":1}` {
		t.Fatalf("usage status %d %s", w.Code, w.Body.String())
	}
	// Without an account token nothing reaches the store.
	for _, method := range []string{"PUT", "GET", "DELETE"} {
		s = &blobFixture{}
		if w = serve(s, method, "/v3/blobs/"+id, "application/octet-stream", header, strings.NewReader("x"), false); w.Code != 401 || s.calls != 0 {
			t.Fatal(method + " without token: " + strconv.Itoa(w.Code))
		}
	}
}

func TestBlobRoutesRegisteredWithStore(t *testing.T) {
	gin.SetMode(gin.TestMode)
	previous := database.DB
	database.DB = sqlx.NewDb(nil, "mysql")
	defer func() { database.DB = previous; SetBlobStore(nil) }()
	paths := func() map[string]bool {
		r := gin.New()
		UseRouter(r)
		found := map[string]bool{}
		for _, route := range r.Routes() {
			found[route.Method+" "+route.Path] = true
		}
		return found
	}
	if paths()["GET /v3/blobs/:id"] {
		t.Fatal("blob routes without a store")
	}
	SetBlobStore(&blobFixture{})
	found := paths()
	for _, route := range []string{"PUT /v3/blobs/:id", "GET /v3/blobs/:id", "DELETE /v3/blobs/:id", "GET /v3/blobs", "GET /v3/blobs/usage"} {
		if !found[route] {
			t.Fatal("missing " + route)
		}
	}
}
