package blob

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"thread_api/service/vault"
)

func TestValidID(t *testing.T) {
	if !ValidID(strings.Repeat("0a", 16)) || !ValidID("0123456789abcdef0123456789abcdef") {
		t.Fatal("random hex id refused")
	}
	for _, id := range []string{
		"", "usage", strings.Repeat("a", 31), strings.Repeat("a", 33), strings.Repeat("A", 32),
		"../" + strings.Repeat("a", 29), strings.Repeat("a", 30) + "/a", strings.Repeat("a", 30) + "\\a",
		strings.Repeat(".", 32), "." + strings.Repeat("a", 31), strings.Repeat("a", 31) + "\x00",
		strings.Repeat("a", 31) + "\n", strings.Repeat("g", 32), strings.Repeat("a", 30) + "é",
	} {
		if ValidID(id) {
			t.Fatalf("accepted %q", id)
		}
	}
}

// Ids are checked before anything else: a store without a database must not be reached.
func TestRejectBadIDsFirst(t *testing.T) {
	s := New(nil, t.TempDir(), DefaultLimit)
	ctx := context.Background()
	for _, id := range []string{"../../etc/passwd", "..", strings.Repeat("A", 32)} {
		if _, _, err := s.Put(ctx, "fixture-user", nil, id, strings.NewReader("x")); !errors.Is(err, vault.ErrInvalid) {
			t.Fatal("put", id, err)
		}
		if _, _, err := s.Get(ctx, "fixture-user", nil, id); !errors.Is(err, vault.ErrInvalid) {
			t.Fatal("get", id, err)
		}
		if err := s.Delete(ctx, "fixture-user", nil, id); !errors.Is(err, vault.ErrInvalid) {
			t.Fatal("delete", id, err)
		}
		if _, err := s.List(ctx, "fixture-user", nil, id); !errors.Is(err, vault.ErrInvalid) {
			t.Fatal("list", id, err)
		}
	}
}

func TestVaultFoldersAreHashes(t *testing.T) {
	root := t.TempDir()
	s := New(nil, root, DefaultLimit)
	name := regexp.MustCompile(`^[0-9a-f]{64}$`)
	seen := map[string]bool{}
	for _, vaultID := range []string{"fixture", "Fixture", "../../etc", ".staging", "a/b"} {
		dir := s.vaultDir(vaultID)
		if filepath.Dir(dir) != root || !name.MatchString(filepath.Base(dir)) || seen[dir] {
			t.Fatalf("vault folder %q", dir)
		}
		seen[dir] = true
	}
}

func TestStageChecksSignedSizeAndDigest(t *testing.T) {
	s := New(nil, t.TempDir(), DefaultLimit)
	if err := s.Prepare(); err != nil {
		t.Fatal(err)
	}
	body := []byte("CIPHERTEXT")
	sum := sha256.Sum256(body)
	name, err := s.stage(bytes.NewReader(body), uint64(len(body)), sum[:])
	if err != nil {
		t.Fatal(err)
	}
	if stored, err := os.ReadFile(name); err != nil || !bytes.Equal(stored, body) || filepath.Dir(name) != filepath.Join(s.dir, staging) {
		t.Fatal("staged file", err)
	}
	os.Remove(name)
	other := sha256.Sum256([]byte("OTHER"))
	big := make([]byte, MaxBytes+1)
	for _, tc := range []struct {
		name   string
		body   io.Reader
		size   uint64
		digest []byte
		want   error
	}{
		{"digest", bytes.NewReader(body), uint64(len(body)), other[:], vault.ErrInvalid},
		{"short", bytes.NewReader(body), uint64(len(body)) + 1, sum[:], vault.ErrInvalid},
		{"long", bytes.NewReader(append(body, 'x')), uint64(len(body)), sum[:], vault.ErrInvalid},
		{"over limit", bytes.NewReader(big), MaxBytes, sum[:], ErrTooLarge},
		{"over reader limit", http.MaxBytesReader(httptest.NewRecorder(), io.NopCloser(bytes.NewReader(big)), MaxBytes), MaxBytes, sum[:], ErrTooLarge},
		{"broken body", io.MultiReader(bytes.NewReader(body), errorReader{}), uint64(len(body)), sum[:], errFiles},
	} {
		if _, err := s.stage(tc.body, tc.size, tc.digest); !errors.Is(err, tc.want) {
			t.Fatalf("%s: %v", tc.name, err)
		}
	}
	// Refused bodies leave nothing behind.
	if left, _ := os.ReadDir(filepath.Join(s.dir, staging)); len(left) != 0 {
		t.Fatal("staged files left", len(left))
	}
	// A missing staging folder is a storage failure, not a client error.
	if err := os.RemoveAll(filepath.Join(s.dir, staging)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.stage(bytes.NewReader(body), uint64(len(body)), sum[:]); !errors.Is(err, errFiles) {
		t.Fatal("missing staging folder", err)
	}
}

type errorReader struct{}

func (errorReader) Read([]byte) (int, error) { return 0, errors.New("connection reset") }

func TestPrepareAndRemoveVault(t *testing.T) {
	s := New(nil, filepath.Join(t.TempDir(), "blobs"), DefaultLimit)
	if err := s.Prepare(); err != nil {
		t.Fatal(err)
	}
	stale := filepath.Join(s.dir, staging, "put-crashed")
	if err := os.WriteFile(stale, []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.Prepare(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Fatal("crashed upload kept", err)
	}
	id := strings.Repeat("ab", 16)
	for _, vaultID := range []string{"one", "two"} {
		if err := os.MkdirAll(s.vaultDir(vaultID), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(s.path(vaultID, id), []byte("CIPHERTEXT"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ {
		if err := s.RemoveVault("one"); err != nil {
			t.Fatal("remove", i, err)
		}
	}
	if _, err := os.Stat(s.vaultDir("one")); !os.IsNotExist(err) {
		t.Fatal("vault folder kept", err)
	}
	if _, err := os.Stat(s.path("two", id)); err != nil {
		t.Fatal("other vault removed", err)
	}
}
