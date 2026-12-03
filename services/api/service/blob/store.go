// Package blob stores opaque encrypted photo blobs (#114). Clients encrypt each
// photo with its own random key before uploading it; the server keeps only the
// ciphertext, its size and digest. The key and the blob id live inside the
// encrypted task record, so the server cannot tell which task uses a blob, and
// every expiry or cleanup decision is made by clients.
package blob

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"thread_api/service/vault"
	"time"
)

const (
	// MaxBytes is the largest blob body; it fits one Cloudflare-proxied request.
	MaxBytes = 8 << 20
	// DefaultLimit is the ciphertext a vault may store in total.
	DefaultLimit = int64(1) << 30
	// DefaultDir is used when BLOB_STORAGE_DIR is not set.
	DefaultDir = "data/blobs"
	// PageSize is the number of blobs in one list page.
	PageSize = 500

	dbTimeout = 30 * time.Second
	staging   = ".staging"
)

var (
	ErrTooLarge = errors.New("BLOB_TOO_LARGE")
	ErrQuota    = errors.New("STORAGE_QUOTA_EXCEEDED")
	ErrNotFound = errors.New("BLOB_NOT_FOUND")
	ErrConflict = errors.New("BLOB_CONFLICT")
	// errFiles keeps file system paths and messages out of responses and logs.
	errFiles = errors.New("BLOB_FILES_UNAVAILABLE")
)

// Blob ids are 16 random bytes in lowercase hex, made by the client. The fixed
// alphabet keeps every id a plain file name on every file system.
var idPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)

// ValidID reports whether id is a well-formed blob id.
func ValidID(id string) bool { return idPattern.MatchString(id) }

type Info struct {
	ID        string `json:"id"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"createdAt"`
}
type Page struct {
	Blobs []Info `json:"blobs"`
	Next  string `json:"next"`
	More  bool   `json:"more"`
}
type Usage struct {
	Used  int64 `json:"used"`
	Limit int64 `json:"limit"`
	Count int64 `json:"count"`
}

// Store keeps one file per blob under a folder per vault and the metadata in
// vault_blobs. Only one API server may use a folder at a time.
type Store struct {
	db    *sql.DB
	dir   string
	limit int64
	auth  *vault.Store
}

func New(db *sql.DB, dir string, limit int64) *Store {
	return &Store{db: db, dir: dir, limit: limit, auth: &vault.Store{DB: db}}
}

// Prepare creates the folders and removes uploads a crash left half written.
func (s *Store) Prepare() error {
	stage := filepath.Join(s.dir, staging)
	if err := os.RemoveAll(stage); err != nil {
		return err
	}
	return os.MkdirAll(stage, 0o700)
}

// Vault folders are named by a hash of the vault id, so no id becomes a path.
func (s *Store) vaultDir(vaultID string) string {
	sum := sha256.Sum256([]byte(vaultID))
	return filepath.Join(s.dir, hex.EncodeToString(sum[:]))
}
func (s *Store) path(vaultID, id string) string { return filepath.Join(s.vaultDir(vaultID), id) }

func (s *Store) authorize(ctx context.Context, uid string, proof []byte, operation string, parameters int) (vault.DeviceRequest, error) {
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	p, err := s.auth.AuthorizeRequest(ctx, uid, proof, operation)
	if err == nil && len(p.Parameters) != parameters {
		err = vault.ErrInvalid
	}
	return p, err
}

// check rechecks the proof against the stored vault and device in tx. Writes
// take the vault row for update, which orders them with membership changes,
// other uploads (quota) and account deletion.
func check(ctx context.Context, tx *sql.Tx, uid string, p vault.DeviceRequest, write bool) error {
	return checkVault(ctx, tx, uid, p, write, write)
}

// checkVault is check with the row lock chosen apart from the write role, for
// a read-only look before an upload's body is read (precheck).
func checkVault(ctx context.Context, tx *sql.Tx, uid string, p vault.DeviceRequest, write, lock bool) error {
	query := `SELECT mode,epoch,membership_revision,current_key_generation FROM vaults WHERE vault_id=? AND account_id=?`
	if lock {
		query += " FOR UPDATE"
	}
	var mode, epoch string
	var revision, generation uint64
	err := tx.QueryRowContext(ctx, query, p.VaultID, uid).Scan(&mode, &epoch, &revision, &generation)
	if err == sql.ErrNoRows {
		return vault.ErrForbidden
	}
	if err != nil {
		return err
	}
	if mode != "active" {
		return vault.ErrInactive
	}
	if epoch != p.Epoch || revision != p.MembershipRevision || generation != p.KeyGeneration {
		return vault.ErrConflict
	}
	var role string
	err = tx.QueryRowContext(ctx, `SELECT role FROM vault_devices WHERE vault_id=? AND device_id=? AND revoked_revision IS NULL`, p.VaultID, p.DeviceID).Scan(&role)
	if err == sql.ErrNoRows || (err == nil && write && role != "write") {
		return vault.ErrForbidden
	}
	return err
}

func (s *Store) read(ctx context.Context) (*sql.Tx, error) {
	return s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
}

// precheck refuses an upload from a read device, a revoked device, an inactive
// vault or a stale membership before its body is read, so a refused upload
// never streams up to 8 MiB into staging. Put checks again under the vault row
// lock before it stores anything.
func (s *Store) precheck(ctx context.Context, uid string, p vault.DeviceRequest) error {
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	tx, err := s.read(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return checkVault(ctx, tx, uid, p, true, false)
}

// Put stores body as blob id. Uploading the same bytes again succeeds without
// a change (created is false); other bytes under a used id conflict.
func (s *Store) Put(ctx context.Context, uid string, proof []byte, id string, body io.Reader) (info Info, created bool, err error) {
	if !ValidID(id) {
		return Info{}, false, vault.ErrInvalid
	}
	p, err := s.authorize(ctx, uid, proof, "blob-put", 3)
	if err != nil {
		return Info{}, false, err
	}
	size, sizeOK := p.Parameters["size"].(uint64)
	digest, digestOK := p.Parameters["sha256"].([]byte)
	if p.Parameters["blobId"] != id || !sizeOK || size == 0 || !digestOK || len(digest) != sha256.Size {
		return Info{}, false, vault.ErrInvalid
	}
	if size > MaxBytes {
		return Info{}, false, ErrTooLarge
	}
	if err = s.precheck(ctx, uid, p); err != nil {
		return Info{}, false, err
	}
	staged, err := s.stage(body, size, digest)
	if err != nil {
		return Info{}, false, err
	}
	// Nothing to remove once the file has been moved into place.
	defer os.Remove(staged)

	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Info{}, false, err
	}
	defer tx.Rollback()
	if err = check(ctx, tx, uid, p, true); err != nil {
		return Info{}, false, err
	}
	target := s.path(p.VaultID, id)
	info.ID = id
	var stored []byte
	err = tx.QueryRowContext(ctx, `SELECT byte_size,sha256,created_at_ms FROM vault_blobs WHERE vault_id=? AND blob_id=?`, p.VaultID, id).Scan(&info.Size, &stored, &info.CreatedAt)
	if err == nil {
		if info.Size != int64(size) || !bytes.Equal(stored, digest) {
			return Info{}, false, ErrConflict
		}
		// The same bytes again: put the file back if it went missing.
		if _, err = os.Stat(target); errors.Is(err, fs.ErrNotExist) {
			err = place(staged, target)
		} else if err != nil {
			err = errFiles
		}
		if err != nil {
			return Info{}, false, err
		}
		return info, false, tx.Commit()
	}
	if err != sql.ErrNoRows {
		return Info{}, false, err
	}
	var used int64
	if err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(byte_size),0) FROM vault_blobs WHERE vault_id=?`, p.VaultID).Scan(&used); err != nil {
		return Info{}, false, err
	}
	if used+int64(size) > s.limit {
		return Info{}, false, ErrQuota
	}
	info = Info{id, int64(size), time.Now().UnixMilli()}
	_, err = tx.ExecContext(ctx, `INSERT INTO vault_blobs(vault_id,blob_id,byte_size,sha256,created_at_ms,device_id) VALUES(?,?,?,?,?,?)`, p.VaultID, id, size, digest, info.CreatedAt, p.DeviceID)
	if err != nil {
		return Info{}, false, err
	}
	if err = place(staged, target); err != nil {
		return Info{}, false, err
	}
	if err = tx.Commit(); err != nil {
		_ = os.Remove(target)
		return Info{}, false, err
	}
	return info, true, nil
}

// stage streams the body into a staging file and checks it against the signed
// size and digest.
func (s *Store) stage(body io.Reader, size uint64, digest []byte) (string, error) {
	f, err := os.CreateTemp(filepath.Join(s.dir, staging), "put-")
	if err != nil {
		return "", errFiles
	}
	name := f.Name()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(body, MaxBytes+1))
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge) || n > MaxBytes:
		err = ErrTooLarge
	case err != nil:
		// The client went away or the disk failed; neither is the client's fault to report.
		err = errFiles
	case uint64(n) != size || !bytes.Equal(h.Sum(nil), digest):
		err = vault.ErrInvalid
	case f.Sync() != nil:
		err = errFiles
	}
	if closeErr := f.Close(); err == nil && closeErr != nil {
		err = errFiles
	}
	if err != nil {
		_ = os.Remove(name)
		return "", err
	}
	return name, nil
}

// place moves a staged file to its final name in one rename, so readers see
// either no file or the whole blob.
func place(staged, target string) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return errFiles
	}
	if err := os.Rename(staged, target); err != nil {
		return errFiles
	}
	// Make the rename durable. Folders cannot be synced on Windows; ignore that.
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

// Get opens blob id for reading. The caller closes it.
func (s *Store) Get(ctx context.Context, uid string, proof []byte, id string) (io.ReadCloser, Info, error) {
	if !ValidID(id) {
		return nil, Info{}, vault.ErrInvalid
	}
	p, err := s.authorize(ctx, uid, proof, "blob-get", 1)
	if err != nil {
		return nil, Info{}, err
	}
	if p.Parameters["blobId"] != id {
		return nil, Info{}, vault.ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	tx, err := s.read(ctx)
	if err != nil {
		return nil, Info{}, err
	}
	defer tx.Rollback()
	if err = check(ctx, tx, uid, p, false); err != nil {
		return nil, Info{}, err
	}
	info := Info{ID: id}
	err = tx.QueryRowContext(ctx, `SELECT byte_size,created_at_ms FROM vault_blobs WHERE vault_id=? AND blob_id=?`, p.VaultID, id).Scan(&info.Size, &info.CreatedAt)
	if err == sql.ErrNoRows {
		return nil, Info{}, ErrNotFound
	}
	if err != nil {
		return nil, Info{}, err
	}
	if err = tx.Commit(); err != nil {
		return nil, Info{}, err
	}
	f, err := os.Open(s.path(p.VaultID, id))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, Info{}, ErrNotFound
	}
	if err != nil {
		return nil, Info{}, errFiles
	}
	if stat, err := f.Stat(); err != nil || stat.Size() != info.Size {
		f.Close()
		return nil, Info{}, errFiles
	}
	return f, info, nil
}

// Delete removes blob id. Deleting a blob that is already gone succeeds.
func (s *Store) Delete(ctx context.Context, uid string, proof []byte, id string) error {
	if !ValidID(id) {
		return vault.ErrInvalid
	}
	p, err := s.authorize(ctx, uid, proof, "blob-delete", 1)
	if err != nil {
		return err
	}
	if p.Parameters["blobId"] != id {
		return vault.ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = check(ctx, tx, uid, p, true); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM vault_blobs WHERE vault_id=? AND blob_id=?`, p.VaultID, id); err != nil {
		return err
	}
	// The file goes before the commit, so a deleted row never leaves a file behind.
	if err = os.Remove(s.path(p.VaultID, id)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return errFiles
	}
	return tx.Commit()
}

// List returns the vault's blobs in id order after the given id.
func (s *Store) List(ctx context.Context, uid string, proof []byte, after string) (Page, error) {
	if after != "" && !ValidID(after) {
		return Page{}, vault.ErrInvalid
	}
	p, err := s.authorize(ctx, uid, proof, "blob-list", 1)
	if err != nil {
		return Page{}, err
	}
	if signed, ok := p.Parameters["after"].(string); !ok || signed != after {
		return Page{}, vault.ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	tx, err := s.read(ctx)
	if err != nil {
		return Page{}, err
	}
	defer tx.Rollback()
	if err = check(ctx, tx, uid, p, false); err != nil {
		return Page{}, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT blob_id,byte_size,created_at_ms FROM vault_blobs WHERE vault_id=? AND blob_id>? ORDER BY blob_id LIMIT ?`, p.VaultID, after, PageSize+1)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	page := Page{make([]Info, 0), after, false}
	for rows.Next() {
		if len(page.Blobs) == PageSize {
			page.More = true
			break
		}
		var info Info
		if err = rows.Scan(&info.ID, &info.Size, &info.CreatedAt); err != nil {
			return Page{}, err
		}
		page.Blobs = append(page.Blobs, info)
		page.Next = info.ID
	}
	if err = rows.Err(); err != nil {
		return Page{}, err
	}
	rows.Close()
	return page, tx.Commit()
}

// Usage returns the vault's stored bytes and blob count against its limit.
func (s *Store) Usage(ctx context.Context, uid string, proof []byte) (Usage, error) {
	p, err := s.authorize(ctx, uid, proof, "blob-usage", 0)
	if err != nil {
		return Usage{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, dbTimeout)
	defer cancel()
	tx, err := s.read(ctx)
	if err != nil {
		return Usage{}, err
	}
	defer tx.Rollback()
	if err = check(ctx, tx, uid, p, false); err != nil {
		return Usage{}, err
	}
	usage := Usage{Limit: s.limit}
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(SUM(byte_size),0) FROM vault_blobs WHERE vault_id=?`, p.VaultID).Scan(&usage.Count, &usage.Used); err != nil {
		return Usage{}, err
	}
	return usage, tx.Commit()
}

// RemoveVault deletes every file of a vault. Account deletion calls it before
// its commit, so a deleted account never leaves files behind.
func (s *Store) RemoveVault(vaultID string) error {
	if err := os.RemoveAll(s.vaultDir(vaultID)); err != nil {
		return errFiles
	}
	return nil
}
