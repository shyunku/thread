package blob

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"thread_api/service/accountdelete"
	"thread_api/service/database/migrations"
	"thread_api/service/vault"
	"time"

	"github.com/go-sql-driver/mysql"
)

func sign(t *testing.T, key ed25519.PrivateKey, purpose string, body map[string]interface{}) []byte {
	t.Helper()
	message, err := vault.Encode([]interface{}{vault.Suite, purpose, body})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := vault.Encode(map[string]interface{}{"body": body, "signature": []byte(ed25519.Sign(key, message))})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func testDevice(id string, seed byte, role string, authorize bool) (map[string]interface{}, ed25519.PrivateKey) {
	key := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{seed}, 32))
	return map[string]interface{}{"id": id, "role": role, "canAuthorizeDevices": authorize, "signingKey": []byte(key.Public().(ed25519.PublicKey)), "encryptionKey": bytes.Repeat([]byte{seed + 1}, 32)}, key
}

// fixtureVault is a synthetic account with a signed vault and its device keys.
type fixtureVault struct {
	uid, id, head        string
	revision, generation uint64
	keys                 map[string]ed25519.PrivateKey
	store                *vault.Store
}

func newVault(t *testing.T, ctx context.Context, db *sql.DB, uid, id string, seed byte) *fixtureVault {
	t.Helper()
	for _, query := range []string{"INSERT INTO user_master(uid) VALUES(?)", "INSERT INTO sync_users(uid,mode) VALUES(?,'e2ee_pending')"} {
		if _, err := db.ExecContext(ctx, query, uid); err != nil {
			t.Fatal(err)
		}
	}
	owner, key := testDevice("owner", seed, "write", true)
	_, recovery := testDevice("recovery", seed+100, "write", true)
	genesis := sign(t, key, "genesis", map[string]interface{}{"schema": uint64(1), "vaultId": id, "recoveryKey": []byte(recovery.Public().(ed25519.PublicKey)), "owner": owner})
	store := &vault.Store{DB: db}
	head, err := store.Create(ctx, uid, genesis)
	if err != nil {
		t.Fatal(err)
	}
	return &fixtureVault{uid, id, head.Digest, 0, 1, map[string]ed25519.PrivateKey{"owner": key}, store}
}

func (v *fixtureVault) membership(t *testing.T, ctx context.Context, body map[string]interface{}) {
	t.Helper()
	body["vaultId"] = v.id
	body["revision"] = v.revision + 1
	body["previous"] = v.head
	body["signer"] = "owner"
	body["expiresAt"] = uint64(time.Now().Add(time.Minute).UnixMilli())
	body["requestId"] = fmt.Sprintf("membership-%d", v.revision+1)
	head, err := v.store.ApplyPending(ctx, v.uid, sign(t, v.keys["owner"], "membership", body))
	if err != nil {
		t.Fatal(err)
	}
	v.head, v.revision = head.Digest, head.Revision
}
func (v *fixtureVault) add(t *testing.T, ctx context.Context, id string, seed byte, role string) {
	device, key := testDevice(id, seed, role, false)
	v.keys[id] = key
	v.membership(t, ctx, map[string]interface{}{"operation": "add", "device": device})
}
func (v *fixtureVault) revoke(t *testing.T, ctx context.Context, id string) {
	v.membership(t, ctx, map[string]interface{}{"operation": "revoke", "deviceId": id})
}

// Synthetic-only activation, as in the vault tests.
func (v *fixtureVault) activate(t *testing.T, ctx context.Context, db *sql.DB) {
	if _, err := db.ExecContext(ctx, "UPDATE vaults SET mode='active' WHERE vault_id=?", v.id); err != nil {
		t.Fatal(err)
	}
}

func (v *fixtureVault) proof(t *testing.T, device, operation string, parameters map[string]interface{}, change func(map[string]interface{})) []byte {
	t.Helper()
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		t.Fatal(err)
	}
	body := map[string]interface{}{"schema": uint64(1), "vaultId": v.id, "deviceId": device, "epoch": "1",
		"membershipRevision": v.revision, "keyGeneration": v.generation, "operation": operation, "parameters": parameters,
		"requestId": hex.EncodeToString(nonce), "expiresAt": uint64(time.Now().Add(time.Minute).UnixMilli())}
	if change != nil {
		change(body)
	}
	return sign(t, v.keys[device], "request", body)
}
func (v *fixtureVault) putProof(t *testing.T, device, id string, body []byte) []byte {
	sum := sha256.Sum256(body)
	return v.proof(t, device, "blob-put", map[string]interface{}{"blobId": id, "size": uint64(len(body)), "sha256": sum[:]}, nil)
}
func (v *fixtureVault) put(t *testing.T, ctx context.Context, s *Store, device, id string, body []byte) (Info, bool, error) {
	return s.Put(ctx, v.uid, v.putProof(t, device, id, body), id, bytes.NewReader(body))
}
func (v *fixtureVault) idProof(t *testing.T, device, operation, id string) []byte {
	return v.proof(t, device, operation, map[string]interface{}{"blobId": id}, nil)
}

func blobID(n int) string { return fmt.Sprintf("%032x", n) }

// countingReader counts the body bytes a store read.
type countingReader struct {
	r io.Reader
	n int
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += n
	return n, err
}

func count(t *testing.T, ctx context.Context, db *sql.DB, query string, args ...interface{}) int {
	t.Helper()
	var n int
	if err := db.QueryRowContext(ctx, query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func files(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return len(entries)
}

func TestMySQLBlobStore(t *testing.T) {
	dsn := os.Getenv("THREAD_BLOB_TEST_DSN")
	if dsn == "" {
		t.Skip("requires empty thread_blob_test_* database")
	}
	cfg, err := mysql.ParseDSN(dsn)
	if err != nil || !strings.HasPrefix(cfg.DBName, "thread_blob_test_") {
		t.Fatal("isolated database required")
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if count(t, ctx, db, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()") != 0 {
		t.Fatal("empty database required")
	}
	for _, query := range []string{
		`CREATE TABLE user_master(uid VARCHAR(255) PRIMARY KEY) ENGINE=InnoDB`,
		"CREATE TABLE transactions(txid INT,version INT,type INT,`from` VARCHAR(255),timestamp BIGINT,content BLOB,hash VARCHAR(255)) ENGINE=InnoDB",
		`CREATE TABLE blocks(uid VARCHAR(255),block_number BIGINT,state LONGBLOB,transitions LONGBLOB,tx_hash VARCHAR(255),block_hash VARCHAR(255),prev_block_hash VARCHAR(255)) ENGINE=InnoDB`,
	} {
		if _, err = db.ExecContext(ctx, query); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = migrations.Run(ctx, db, migrations.Server); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "blobs")
	store := New(db, dir, DefaultLimit)
	if err = store.Prepare(); err != nil {
		t.Fatal(err)
	}
	main := newVault(t, ctx, db, "fixture-user", "fixture-vault", 3)
	main.add(t, ctx, "reader", 4, "read")
	main.add(t, ctx, "revoked", 5, "write")
	main.revoke(t, ctx, "revoked")
	other := newVault(t, ctx, db, "other-user", "other-vault", 13)
	body := []byte("CIPHERTEXT-ONE")

	// A vault that is not active stores nothing.
	if _, _, err = main.put(t, ctx, store, "owner", blobID(1), body); !errors.Is(err, vault.ErrInactive) {
		t.Fatal("pending vault upload", err)
	}
	main.activate(t, ctx, db)
	other.activate(t, ctx, db)

	t.Run("idempotent upload and conflict", func(t *testing.T) {
		info, created, err := main.put(t, ctx, store, "owner", blobID(1), body)
		if err != nil || !created || info.ID != blobID(1) || info.Size != int64(len(body)) || info.CreatedAt <= 0 {
			t.Fatal("upload", info, created, err)
		}
		if stored, err := os.ReadFile(store.path(main.id, blobID(1))); err != nil || !bytes.Equal(stored, body) {
			t.Fatal("stored file", err)
		}
		if count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id=? AND blob_id=? AND device_id='owner' AND byte_size=?", main.id, blobID(1), len(body)) != 1 {
			t.Fatal("metadata row")
		}
		retry, created, err := main.put(t, ctx, store, "owner", blobID(1), body)
		if err != nil || created || retry != info {
			t.Fatal("same bytes retry", retry, created, err)
		}
		// Replaying the exact proof with the same bytes is harmless.
		raw := main.putProof(t, "owner", blobID(1), body)
		for i := 0; i < 2; i++ {
			if _, created, err = store.Put(ctx, main.uid, raw, blobID(1), bytes.NewReader(body)); err != nil || created {
				t.Fatal("replay", err)
			}
		}
		if _, _, err = main.put(t, ctx, store, "owner", blobID(1), []byte("OTHER-BYTES")); !errors.Is(err, ErrConflict) {
			t.Fatal("different bytes under a used id", err)
		}
		if stored, _ := os.ReadFile(store.path(main.id, blobID(1))); !bytes.Equal(stored, body) {
			t.Fatal("conflict changed the file")
		}
	})

	t.Run("upload proof checks", func(t *testing.T) {
		id := blobID(2)
		sum := sha256.Sum256(body)
		otherSum := sha256.Sum256([]byte("OTHER"))
		params := func(change func(map[string]interface{})) map[string]interface{} {
			p := map[string]interface{}{"blobId": id, "size": uint64(len(body)), "sha256": sum[:]}
			if change != nil {
				change(p)
			}
			return p
		}
		tampered := main.putProof(t, "owner", id, body)
		tampered[len(tampered)-1] ^= 1
		for _, tc := range []struct {
			name string
			uid  string
			raw  []byte
			id   string
			want error
		}{
			{"other account", "other-user", main.putProof(t, "owner", id, body), id, vault.ErrForbidden},
			{"read device", "", main.putProof(t, "reader", id, body), id, vault.ErrForbidden},
			{"revoked device", "", main.putProof(t, "revoked", id, body), id, vault.ErrForbidden},
			{"other vault key", "", sign(t, other.keys["owner"], "request", map[string]interface{}{"schema": uint64(1), "vaultId": main.id, "deviceId": "owner", "epoch": "1", "membershipRevision": main.revision, "keyGeneration": main.generation, "operation": "blob-put", "parameters": params(nil), "requestId": "forged", "expiresAt": uint64(time.Now().Add(time.Minute).UnixMilli())}), id, vault.ErrInvalid},
			{"tampered", "", tampered, id, vault.ErrInvalid},
			{"not cbor", "", []byte("not a proof"), id, vault.ErrInvalid},
			{"stale membership", "", main.proof(t, "owner", "blob-put", params(nil), func(b map[string]interface{}) { b["membershipRevision"] = main.revision - 1 }), id, vault.ErrConflict},
			{"future key generation", "", main.proof(t, "owner", "blob-put", params(nil), func(b map[string]interface{}) { b["keyGeneration"] = main.generation + 1 }), id, vault.ErrConflict},
			{"other epoch", "", main.proof(t, "owner", "blob-put", params(nil), func(b map[string]interface{}) { b["epoch"] = "2" }), id, vault.ErrConflict},
			{"expired", "", main.proof(t, "owner", "blob-put", params(nil), func(b map[string]interface{}) { b["expiresAt"] = uint64(time.Now().Add(-time.Second).UnixMilli()) }), id, vault.ErrInvalid},
			{"far expiry", "", main.proof(t, "owner", "blob-put", params(nil), func(b map[string]interface{}) { b["expiresAt"] = uint64(time.Now().Add(6 * time.Minute).UnixMilli()) }), id, vault.ErrInvalid},
			{"get operation", "", main.proof(t, "owner", "blob-get", params(nil), nil), id, vault.ErrInvalid},
			{"sync operation", "", main.proof(t, "owner", "pull", params(nil), nil), id, vault.ErrInvalid},
			{"other path id", "", main.putProof(t, "owner", id, body), blobID(3), vault.ErrInvalid},
			{"other digest", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["sha256"] = otherSum[:] }), nil), id, vault.ErrInvalid},
			{"other size", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["size"] = uint64(len(body) + 1) }), nil), id, vault.ErrInvalid},
			{"zero size", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["size"] = uint64(0) }), nil), id, vault.ErrInvalid},
			{"string size", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["size"] = "14" }), nil), id, vault.ErrInvalid},
			{"short digest", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["sha256"] = sum[:16] }), nil), id, vault.ErrInvalid},
			{"extra parameter", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["taskId"] = "x" }), nil), id, vault.ErrInvalid},
			{"signed size over limit", "", main.proof(t, "owner", "blob-put", params(func(p map[string]interface{}) { p["size"] = uint64(MaxBytes + 1) }), nil), id, ErrTooLarge},
		} {
			uid := tc.uid
			if uid == "" {
				uid = main.uid
			}
			reader := &countingReader{r: bytes.NewReader(body)}
			if _, _, err := store.Put(ctx, uid, tc.raw, tc.id, reader); !errors.Is(err, tc.want) {
				t.Fatalf("%s: %v", tc.name, err)
			}
			// A device or vault refusal comes before the body is read (#114.6).
			if (errors.Is(tc.want, vault.ErrForbidden) || errors.Is(tc.want, vault.ErrConflict)) && reader.n != 0 {
				t.Fatalf("%s: read %d body bytes before refusing", tc.name, reader.n)
			}
		}
		if count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs") != 1 || files(t, store.vaultDir(main.id)) != 1 || files(t, filepath.Join(dir, staging)) != 0 {
			t.Fatal("refused upload left data")
		}
	})

	t.Run("size limit", func(t *testing.T) {
		big := bytes.Repeat([]byte{7}, MaxBytes+1)
		if _, _, err := main.put(t, ctx, store, "owner", blobID(4), big); !errors.Is(err, ErrTooLarge) {
			t.Fatal("signed oversize", err)
		}
		// The body is longer than the signed maximum size.
		sum := sha256.Sum256(big[:MaxBytes])
		raw := main.proof(t, "owner", "blob-put", map[string]interface{}{"blobId": blobID(4), "size": uint64(MaxBytes), "sha256": sum[:]}, nil)
		if _, _, err := store.Put(ctx, main.uid, raw, blobID(4), bytes.NewReader(big)); !errors.Is(err, ErrTooLarge) {
			t.Fatal("oversize body", err)
		}
		if _, created, err := main.put(t, ctx, store, "owner", blobID(4), big[:MaxBytes]); err != nil || !created {
			t.Fatal("largest blob", err)
		}
		if files(t, filepath.Join(dir, staging)) != 0 {
			t.Fatal("staging not empty")
		}
	})

	t.Run("download", func(t *testing.T) {
		for _, device := range []string{"owner", "reader"} {
			file, info, err := store.Get(ctx, main.uid, main.idProof(t, device, "blob-get", blobID(1)), blobID(1))
			if err != nil {
				t.Fatal(device, err)
			}
			stored := new(bytes.Buffer)
			_, err = stored.ReadFrom(file)
			file.Close()
			if err != nil || !bytes.Equal(stored.Bytes(), body) || info.Size != int64(len(body)) {
				t.Fatal("download", device, err)
			}
		}
		for _, tc := range []struct {
			name string
			uid  string
			raw  []byte
			id   string
			want error
		}{
			{"missing", main.uid, main.idProof(t, "reader", "blob-get", blobID(9)), blobID(9), ErrNotFound},
			{"revoked", main.uid, main.idProof(t, "revoked", "blob-get", blobID(1)), blobID(1), vault.ErrForbidden},
			{"other account", other.uid, main.idProof(t, "reader", "blob-get", blobID(1)), blobID(1), vault.ErrForbidden},
			{"other vault", other.uid, other.idProof(t, "owner", "blob-get", blobID(1)), blobID(1), ErrNotFound},
			{"other path id", main.uid, main.idProof(t, "reader", "blob-get", blobID(1)), blobID(4), vault.ErrInvalid},
			{"delete proof", main.uid, main.idProof(t, "owner", "blob-delete", blobID(1)), blobID(1), vault.ErrInvalid},
			{"upload proof", main.uid, main.putProof(t, "owner", blobID(1), body), blobID(1), vault.ErrInvalid},
		} {
			if file, _, err := store.Get(ctx, tc.uid, tc.raw, tc.id); !errors.Is(err, tc.want) {
				if file != nil {
					file.Close()
				}
				t.Fatalf("%s: %v", tc.name, err)
			}
		}
		// A lost file reads as missing until the same bytes are uploaded again.
		if err := os.Remove(store.path(main.id, blobID(1))); err != nil {
			t.Fatal(err)
		}
		if _, _, err := store.Get(ctx, main.uid, main.idProof(t, "reader", "blob-get", blobID(1)), blobID(1)); !errors.Is(err, ErrNotFound) {
			t.Fatal("lost file", err)
		}
		if _, created, err := main.put(t, ctx, store, "owner", blobID(1), body); err != nil || created {
			t.Fatal("restore", err)
		}
		file, _, err := store.Get(ctx, main.uid, main.idProof(t, "reader", "blob-get", blobID(1)), blobID(1))
		if err != nil {
			t.Fatal("restored download", err)
		}
		file.Close()
	})

	t.Run("list paging and usage", func(t *testing.T) {
		total := PageSize + 2
		for n := 0; n < total; n++ {
			if _, err := db.ExecContext(ctx, "INSERT INTO vault_blobs(vault_id,blob_id,byte_size,sha256,created_at_ms,device_id) VALUES(?,?,?,REPEAT('s',32),?,'owner')", other.id, blobID(1000+n), n+1, 1000+n); err != nil {
				t.Fatal(err)
			}
		}
		list := func(after string) (Page, error) {
			return store.List(ctx, other.uid, other.proof(t, "owner", "blob-list", map[string]interface{}{"after": after}, nil), after)
		}
		first, err := list("")
		if err != nil || len(first.Blobs) != PageSize || !first.More || first.Next != blobID(1000+PageSize-1) || first.Blobs[0] != (Info{blobID(1000), 1, 1000}) {
			t.Fatal("first page", len(first.Blobs), first.More, err)
		}
		second, err := list(first.Next)
		if err != nil || len(second.Blobs) != 2 || second.More || second.Next != blobID(1000+total-1) {
			t.Fatal("second page", second, err)
		}
		end, err := list(second.Next)
		if err != nil || len(end.Blobs) != 0 || end.More || end.Next != second.Next {
			t.Fatal("end page", end, err)
		}
		if usage, err := store.Usage(ctx, other.uid, other.proof(t, "owner", "blob-usage", map[string]interface{}{}, nil)); err != nil || usage.Count != int64(total) || usage.Used != int64(total*(total+1)/2) || usage.Limit != DefaultLimit {
			t.Fatal("usage", usage, err)
		}
		// Main vault: reader may list; ids and the cursor are bound to the proof.
		page, err := store.List(ctx, main.uid, main.proof(t, "reader", "blob-list", map[string]interface{}{"after": ""}, nil), "")
		if err != nil || len(page.Blobs) != 2 || page.Blobs[0].ID != blobID(1) || page.Blobs[1].Size != MaxBytes {
			t.Fatal("main list", page, err)
		}
		for _, tc := range []struct {
			name, uid, after string
			raw              []byte
		}{
			{"cursor not signed", main.uid, blobID(1), main.proof(t, "reader", "blob-list", map[string]interface{}{"after": ""}, nil)},
			{"bad cursor", main.uid, "../x", main.proof(t, "reader", "blob-list", map[string]interface{}{"after": "../x"}, nil)},
			{"no cursor", main.uid, "", main.proof(t, "reader", "blob-list", map[string]interface{}{}, nil)},
			{"usage with parameters", main.uid, "", main.proof(t, "reader", "blob-usage", map[string]interface{}{"after": ""}, nil)},
		} {
			var err error
			if strings.HasPrefix(tc.name, "usage") {
				_, err = store.Usage(ctx, tc.uid, tc.raw)
			} else {
				_, err = store.List(ctx, tc.uid, tc.raw, tc.after)
			}
			if !errors.Is(err, vault.ErrInvalid) {
				t.Fatalf("%s: %v", tc.name, err)
			}
		}
		if _, err := store.List(ctx, other.uid, main.proof(t, "reader", "blob-list", map[string]interface{}{"after": ""}, nil), ""); !errors.Is(err, vault.ErrForbidden) {
			t.Fatal("cross-account list", err)
		}
		if _, err := db.ExecContext(ctx, "DELETE FROM vault_blobs WHERE vault_id=?", other.id); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("quota", func(t *testing.T) {
		quota := newVault(t, ctx, db, "quota-user", "quota-vault", 23)
		quota.activate(t, ctx, db)
		small := New(db, dir, 10000)
		for i, tc := range []struct {
			size int
			want error
		}{{4000, nil}, {4000, nil}, {4000, ErrQuota}, {2000, nil}, {1, ErrQuota}} {
			if _, _, err := quota.put(t, ctx, small, "owner", blobID(100+i), bytes.Repeat([]byte{byte(i)}, tc.size)); !errors.Is(err, tc.want) {
				t.Fatal("quota step", i, err)
			}
		}
		// Uploading a stored blob again is not counted twice.
		if _, created, err := quota.put(t, ctx, small, "owner", blobID(100), bytes.Repeat([]byte{0}, 4000)); err != nil || created {
			t.Fatal("retry at quota", err)
		}
		usage, err := small.Usage(ctx, quota.uid, quota.proof(t, "owner", "blob-usage", map[string]interface{}{}, nil))
		if err != nil || usage != (Usage{Used: 10000, Limit: 10000, Count: 3}) {
			t.Fatal("full usage", usage, err)
		}
		if err = small.Delete(ctx, quota.uid, quota.idProof(t, "owner", "blob-delete", blobID(100)), blobID(100)); err != nil {
			t.Fatal(err)
		}
		if _, _, err = quota.put(t, ctx, small, "owner", blobID(110), bytes.Repeat([]byte{9}, 4000)); err != nil {
			t.Fatal("space freed by delete", err)
		}
	})

	t.Run("concurrent uploads", func(t *testing.T) {
		race := newVault(t, ctx, db, "race-user", "race-vault", 33)
		race.activate(t, ctx, db)
		small := New(db, dir, 10000)
		run := func(n int, upload func(i int) (bool, error)) (created int, errs []error) {
			var group sync.WaitGroup
			var mu sync.Mutex
			start := make(chan struct{})
			for i := 0; i < n; i++ {
				group.Add(1)
				go func(i int) {
					defer group.Done()
					<-start
					made, err := upload(i)
					mu.Lock()
					defer mu.Unlock()
					if made {
						created++
					}
					errs = append(errs, err)
				}(i)
			}
			close(start)
			group.Wait()
			return created, errs
		}
		// Eight 3000-byte uploads against 10000 bytes: exactly three fit.
		proofs := make([][]byte, 8)
		for i := range proofs {
			proofs[i] = race.putProof(t, "owner", blobID(200+i), bytes.Repeat([]byte{byte(i)}, 3000))
		}
		created, errs := run(8, func(i int) (bool, error) {
			_, made, err := small.Put(ctx, race.uid, proofs[i], blobID(200+i), bytes.NewReader(bytes.Repeat([]byte{byte(i)}, 3000)))
			return made, err
		})
		quotaErrors := 0
		for _, err := range errs {
			if errors.Is(err, ErrQuota) {
				quotaErrors++
			} else if err != nil {
				t.Fatal(err)
			}
		}
		if created != 3 || quotaErrors != 5 || count(t, ctx, db, "SELECT COALESCE(SUM(byte_size),0) FROM vault_blobs WHERE vault_id=?", race.id) != 9000 || files(t, small.vaultDir(race.id)) != 3 {
			t.Fatal("concurrent quota", created, quotaErrors)
		}
		// The same id and bytes from several devices at once: one creates, all succeed.
		same := bytes.Repeat([]byte{42}, 500)
		for i := range proofs[:6] {
			proofs[i] = race.putProof(t, "owner", blobID(300), same)
		}
		created, errs = run(6, func(i int) (bool, error) {
			_, made, err := small.Put(ctx, race.uid, proofs[i], blobID(300), bytes.NewReader(same))
			return made, err
		})
		for _, err := range errs {
			if err != nil {
				t.Fatal("same bytes", err)
			}
		}
		if created != 1 {
			t.Fatal("same bytes created", created)
		}
		// Different bytes under one new id: one wins, the rest conflict.
		for i := range proofs[:6] {
			proofs[i] = race.putProof(t, "owner", blobID(301), []byte{byte(i), 1, 2, 3})
		}
		created, errs = run(6, func(i int) (bool, error) {
			_, made, err := small.Put(ctx, race.uid, proofs[i], blobID(301), bytes.NewReader([]byte{byte(i), 1, 2, 3}))
			return made, err
		})
		conflicts := 0
		for _, err := range errs {
			if errors.Is(err, ErrConflict) {
				conflicts++
			} else if err != nil {
				t.Fatal("different bytes", err)
			}
		}
		var digest []byte
		if err := db.QueryRowContext(ctx, "SELECT sha256 FROM vault_blobs WHERE vault_id=? AND blob_id=?", race.id, blobID(301)).Scan(&digest); err != nil {
			t.Fatal(err)
		}
		stored, err := os.ReadFile(small.path(race.id, blobID(301)))
		sum := sha256.Sum256(stored)
		if created != 1 || conflicts != 5 || err != nil || !bytes.Equal(sum[:], digest) {
			t.Fatal("different bytes winner", created, conflicts, err)
		}
		if files(t, filepath.Join(dir, staging)) != 0 {
			t.Fatal("staging not empty")
		}
	})

	t.Run("delete", func(t *testing.T) {
		if err := store.Delete(ctx, main.uid, main.idProof(t, "reader", "blob-delete", blobID(1)), blobID(1)); !errors.Is(err, vault.ErrForbidden) {
			t.Fatal("reader delete", err)
		}
		if err := store.Delete(ctx, main.uid, main.idProof(t, "owner", "blob-get", blobID(1)), blobID(1)); !errors.Is(err, vault.ErrInvalid) {
			t.Fatal("get proof deleted", err)
		}
		if err := store.Delete(ctx, other.uid, main.idProof(t, "owner", "blob-delete", blobID(1)), blobID(1)); !errors.Is(err, vault.ErrForbidden) {
			t.Fatal("cross-account delete", err)
		}
		for i := 0; i < 2; i++ {
			if err := store.Delete(ctx, main.uid, main.idProof(t, "owner", "blob-delete", blobID(1)), blobID(1)); err != nil {
				t.Fatal("delete", i, err)
			}
		}
		if count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id=? AND blob_id=?", main.id, blobID(1)) != 0 {
			t.Fatal("row kept")
		}
		if _, err := os.Stat(store.path(main.id, blobID(1))); !os.IsNotExist(err) {
			t.Fatal("file kept", err)
		}
		if _, _, err := store.Get(ctx, main.uid, main.idProof(t, "reader", "blob-get", blobID(1)), blobID(1)); !errors.Is(err, ErrNotFound) {
			t.Fatal("deleted blob read", err)
		}
		// A deleted id can hold new bytes.
		if _, created, err := main.put(t, ctx, store, "owner", blobID(1), []byte("NEW-BYTES")); err != nil || !created {
			t.Fatal("reuse after delete", err)
		}
	})

	t.Run("account deletion removes rows and files", func(t *testing.T) {
		if _, _, err := other.put(t, ctx, store, "owner", blobID(1), body); err != nil {
			t.Fatal(err)
		}
		otherRows := count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id<>?", main.id)
		otherFiles := files(t, dir)
		mainFiles := files(t, store.vaultDir(main.id))
		if otherRows < 2 || mainFiles != 2 || count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id=?", main.id) != 2 {
			t.Fatal("fixture", mainFiles)
		}
		// When the files cannot be removed nothing is deleted.
		if err := accountdelete.DeleteWithFiles(ctx, db, main.uid, failingRemover{}); err == nil {
			t.Fatal("delete ignored a file failure")
		}
		if count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id=?", main.id) != 2 || count(t, ctx, db, "SELECT COUNT(*) FROM vaults WHERE vault_id=?", main.id) != 1 || files(t, store.vaultDir(main.id)) != 2 {
			t.Fatal("failed delete was not rolled back")
		}
		for i := 0; i < 2; i++ {
			if err := accountdelete.DeleteWithFiles(ctx, db, main.uid, store); err != nil {
				t.Fatal("delete", i, err)
			}
		}
		if count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id=?", main.id) != 0 || count(t, ctx, db, "SELECT COUNT(*) FROM vaults WHERE vault_id=?", main.id) != 0 {
			t.Fatal("rows kept")
		}
		if _, err := os.Stat(store.vaultDir(main.id)); !os.IsNotExist(err) {
			t.Fatal("files kept", err)
		}
		if _, _, err := main.put(t, ctx, store, "owner", blobID(5), body); !errors.Is(err, vault.ErrForbidden) {
			t.Fatal("deleted account upload", err)
		}
		// Other accounts keep everything.
		file, _, err := store.Get(ctx, other.uid, other.idProof(t, "owner", "blob-get", blobID(1)), blobID(1))
		if err != nil {
			t.Fatal("other account blob", err)
		}
		file.Close()
		if count(t, ctx, db, "SELECT COUNT(*) FROM vault_blobs WHERE vault_id<>?", main.id) != otherRows || files(t, dir) != otherFiles-1 {
			t.Fatal("other accounts changed")
		}
	})
}

type failingRemover struct{}

func (failingRemover) RemoveVault(string) error { return errors.New("disk failure") }
