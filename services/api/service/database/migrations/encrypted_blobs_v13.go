package migrations

// Metadata of opaque encrypted photo blobs (#114). The bytes are files on the
// API's blob volume; keys stay inside encrypted task records.
func encryptedBlobsV13() Migration {
	return Migration{Version: 13, Name: "encrypted_blob_storage", Statements: []string{
		`CREATE TABLE vault_blobs (
 vault_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 blob_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 byte_size INT UNSIGNED NOT NULL,
 sha256 BINARY(32) NOT NULL,
 created_at_ms BIGINT NOT NULL,
 device_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 PRIMARY KEY(vault_id,blob_id),
 FOREIGN KEY(vault_id) REFERENCES vaults(vault_id),
 FOREIGN KEY(vault_id,device_id) REFERENCES vault_devices(vault_id,device_id),
 CHECK(byte_size BETWEEN 1 AND 8388608)
 ) ENGINE=InnoDB`,
	}}
}
