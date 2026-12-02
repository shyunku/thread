package v3

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"mime"
	"net/http"
	"thread_api/service/blob"
	"thread_api/service/vault"

	"github.com/gin-gonic/gin"
)

// BlobStore keeps opaque encrypted photo blobs (#114). Every call carries a
// device-signed request proof, which the store checks against the account.
type BlobStore interface {
	Put(ctx context.Context, uid string, proof []byte, id string, body io.Reader) (blob.Info, bool, error)
	Get(ctx context.Context, uid string, proof []byte, id string) (io.ReadCloser, blob.Info, error)
	Delete(ctx context.Context, uid string, proof []byte, id string) error
	List(ctx context.Context, uid string, proof []byte, after string) (blob.Page, error)
	Usage(ctx context.Context, uid string, proof []byte) (blob.Usage, error)
}

var blobStore BlobStore

// SetBlobStore enables the encrypted photo blob routes.
func SetBlobStore(store BlobStore) { blobStore = store }

// BlobProofHeader carries the device-signed request proof: canonical base64
// of the canonical CBOR {body,signature} record.
const BlobProofHeader = "X-Thread-Request"

const maxBlobProof = 4096

func RegisterBlobs(r *gin.Engine, s BlobStore, secret []byte) {
	g := r.Group("/v3/blobs", UserPrincipal(secret))
	respond := func(c *gin.Context, err error) {
		status, code := 500, "BLOB_UNAVAILABLE"
		switch {
		case errors.Is(err, vault.ErrInvalid):
			status, code = 400, "INVALID_SIGNED_RECORD"
		case errors.Is(err, vault.ErrForbidden):
			status, code = 403, "DEVICE_FORBIDDEN"
		case errors.Is(err, vault.ErrInactive):
			status, code = 409, "E2EE_NOT_ACTIVE"
		case errors.Is(err, vault.ErrConflict):
			status, code = 409, "MEMBERSHIP_CONFLICT"
		case errors.Is(err, blob.ErrNotFound):
			status, code = 404, "BLOB_NOT_FOUND"
		case errors.Is(err, blob.ErrConflict):
			status, code = 409, "BLOB_CONFLICT"
		case errors.Is(err, blob.ErrTooLarge):
			status, code = 413, "BLOB_TOO_LARGE"
		case errors.Is(err, blob.ErrQuota):
			status, code = 507, "STORAGE_QUOTA_EXCEEDED"
		}
		c.AbortWithStatusJSON(status, gin.H{"code": code})
	}
	proof := func(c *gin.Context) ([]byte, error) {
		value := c.GetHeader(BlobProofHeader)
		if value == "" || len(value) > maxBlobProof {
			return nil, vault.ErrInvalid
		}
		raw, err := base64.StdEncoding.DecodeString(value)
		if err != nil || base64.StdEncoding.EncodeToString(raw) != value {
			return nil, vault.ErrInvalid
		}
		return raw, nil
	}
	g.PUT("/:id", func(c *gin.Context) {
		body := http.MaxBytesReader(c.Writer, c.Request.Body, blob.MaxBytes)
		fail := func(err error) {
			// Read the rest of a refused body (at most MaxBytes) so the client
			// gets the answer instead of a reset connection.
			if !errors.Is(err, blob.ErrTooLarge) {
				_, _ = io.Copy(io.Discard, body)
			}
			respond(c, err)
		}
		if media, _, err := mime.ParseMediaType(c.GetHeader("Content-Type")); err != nil || media != "application/octet-stream" {
			_, _ = io.Copy(io.Discard, body)
			c.AbortWithStatusJSON(415, gin.H{"code": "OCTET_STREAM_REQUIRED"})
			return
		}
		if c.Request.ContentLength > blob.MaxBytes {
			fail(blob.ErrTooLarge)
			return
		}
		raw, err := proof(c)
		if err != nil {
			fail(err)
			return
		}
		info, created, err := s.Put(c.Request.Context(), c.GetString("uid"), raw, c.Param("id"), body)
		if err != nil {
			fail(err)
			return
		}
		if created {
			c.JSON(201, info)
			return
		}
		c.JSON(200, info)
	})
	g.GET("/:id", func(c *gin.Context) {
		raw, err := proof(c)
		if err != nil {
			respond(c, err)
			return
		}
		file, info, err := s.Get(c.Request.Context(), c.GetString("uid"), raw, c.Param("id"))
		if err != nil {
			respond(c, err)
			return
		}
		defer file.Close()
		c.DataFromReader(200, info.Size, "application/octet-stream", file, map[string]string{"X-Content-Type-Options": "nosniff"})
	})
	g.DELETE("/:id", func(c *gin.Context) {
		raw, err := proof(c)
		if err == nil {
			err = s.Delete(c.Request.Context(), c.GetString("uid"), raw, c.Param("id"))
		}
		if err != nil {
			respond(c, err)
			return
		}
		c.Status(204)
	})
	g.GET("", func(c *gin.Context) {
		raw, err := proof(c)
		if err != nil {
			respond(c, err)
			return
		}
		page, err := s.List(c.Request.Context(), c.GetString("uid"), raw, c.Query("after"))
		if err != nil {
			respond(c, err)
			return
		}
		c.JSON(200, page)
	})
	g.GET("/usage", func(c *gin.Context) {
		raw, err := proof(c)
		if err != nil {
			respond(c, err)
			return
		}
		usage, err := s.Usage(c.Request.Context(), c.GetString("uid"), raw)
		if err != nil {
			respond(c, err)
			return
		}
		c.JSON(200, usage)
	})
}
