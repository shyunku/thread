package main

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
)

// The pipe and the secret of the app run that is open now.
type endpoint struct {
	pipe   string
	secret []byte
}

var (
	errNoEndpoint = errors.New("no endpoint")
	// Local pipes only: \\server\pipe\... would send the handshake over the network.
	pipeName = regexp.MustCompile(`^\\\\\.\\pipe\\[A-Za-z0-9._-]{1,200}$`)
)

// exeFolder is where endpoint.json is looked up: next to this exe and nowhere else. An environment
// variable or an argument could point the helper at another program's pipe, so there is none; the
// development app and the tests use a copy of the exe in their own folder.
func exeFolder() (string, error) {
	exe, err := os.Executable()
	return filepath.Dir(exe), err
}

func readEndpoint(folder string) (endpoint, error) {
	file, err := openShared(filepath.Join(folder, "endpoint.json"))
	if err != nil {
		return endpoint{}, errNoEndpoint
	}
	defer file.Close()
	body, err := io.ReadAll(io.LimitReader(file, 4096))
	if err != nil {
		return endpoint{}, errNoEndpoint
	}
	var raw struct{ Pipe, Secret string }
	if json.Unmarshal(body, &raw) != nil || !pipeName.MatchString(raw.Pipe) {
		return endpoint{}, errNoEndpoint
	}
	secret, err := hex.DecodeString(raw.Secret)
	if err != nil || len(secret) != 32 {
		return endpoint{}, errNoEndpoint
	}
	return endpoint{raw.Pipe, secret}, nil
}

// openShared lets Thread replace or remove the file while it is being read; os.Open does not.
func openShared(path string) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
		nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(handle), path), nil
}
