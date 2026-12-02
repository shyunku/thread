package main

import (
	"context"
	"github.com/joho/godotenv"
	"os"
	"strconv"
	"strings"
	"thread_api/controllers"
	"thread_api/libs/crypto"
	"thread_api/log"
	"thread_api/service/blob"
	"thread_api/service/database"
	"thread_api/service/database/migrations"
	"thread_api/service/pairing"
	"thread_api/service/session"
	"time"
)

const VERSION = "1.0.1"

func main() {
	log.Infof("Starting Thread App Server v%s...", VERSION)

	// Create Jwt secret key if needed
	//crypto.PrintNewJwtSecret()

	// Load environment variables
	log.Info("Initializing environments...")
	if err := godotenv.Load(); err != nil && !os.IsNotExist(err) {
		log.Error(err)
		os.Exit(-1)
	}

	// Check environment variables
	var envCheckKeys = []string{
		"GOOGLE_OAUTH2_CLIENT_ID",
		"GOOGLE_OAUTH2_CLIENT_SECRET",
		"GOOGLE_OAUTH2_REDIRECT_URL",
		"DB_USER",
		"DB_PASSWORD",
		"DB_HOST",
		"DB_PORT",
		"DB_NAME",
		"JWT_ACCESS_SECRET",
		"ADMIN_ID",
		"ADMIN_PASSWORD",
		"JWT_ACCESS_EXPIRE",
		"JWT_REFRESH_SECRET",
		"JWT_REFRESH_EXPIRE",
		"USE_HTTPS",
	}
	missingVariables := make([]string, 0)
	for _, key := range envCheckKeys {
		if os.Getenv(key) == "" {
			missingVariables = append(missingVariables, key)
		}
	}

	if len(missingVariables) > 0 {
		missingVarKeys := strings.Join(missingVariables, ", ")
		log.Error("Missing environment variables: ", missingVarKeys)
		os.Exit(-1)
	}

	// Decide whether the API server terminates TLS itself. Cloudflare Tunnel
	// deployments use HTTP between cloudflared and this private origin.
	useHTTPS, err := strconv.ParseBool(os.Getenv("USE_HTTPS"))
	if err != nil {
		log.Error("Invalid USE_HTTPS value: ", os.Getenv("USE_HTTPS"))
		os.Exit(-1)
	}

	// Encrypted photo blobs (#114) are files in BLOB_STORAGE_DIR, at most
	// BLOB_STORAGE_LIMIT_BYTES of ciphertext per vault.
	blobLimit := blob.DefaultLimit
	if raw := os.Getenv("BLOB_STORAGE_LIMIT_BYTES"); raw != "" {
		blobLimit, err = strconv.ParseInt(raw, 10, 64)
		if err != nil || blobLimit < blob.MaxBytes {
			log.Error("Invalid BLOB_STORAGE_LIMIT_BYTES value: ", raw)
			os.Exit(-1)
		}
	}
	blobDir := os.Getenv("BLOB_STORAGE_DIR")
	if blobDir == "" {
		blobDir = blob.DefaultDir
	}

	// Initialize Jwt
	crypto.Initialize()

	// Initialize database
	log.Info("Initializing database...")
	if _, err := database.Initialize(); err != nil {
		log.Error(err)
		os.Exit(-2)
	}

	// Apply schema changes before loading state or accepting requests.
	migrationCtx, cancelMigration := context.WithTimeout(context.Background(), 2*time.Minute)
	schemaVersion, migrationErr := migrations.Run(migrationCtx, database.DB.DB, migrations.Server)
	cancelMigration()
	if migrationErr != nil {
		log.Error("Database schema migration failed: ", migrationErr)
		os.Exit(-4)
	}
	log.Infof("Database schema version: %d", schemaVersion)

	// Initialize in-memory database
	log.Info("Initializing in-memory database...")
	redisDB := database.NewRedis()
	database.InMemoryDB = redisDB
	controllers.UseSessions(session.NewRedis(redisDB.Client()))
	controllers.UsePairing(pairing.NewRedis(redisDB.Client()))

	// Sync keeps working when the blob folder is not writable; blob requests
	// fail until it is fixed.
	blobs := blob.New(database.DB.DB, blobDir, blobLimit)
	if err := blobs.Prepare(); err != nil {
		log.Error("Blob storage unavailable: ", err)
	}
	controllers.UseBlobs(blobs)
	controllers.UseAccountDeletion(database.DB.DB, blobs)

	// TODO :: check redis connection

	// Run web server with gin
	controllers.RunGin(useHTTPS)
}
