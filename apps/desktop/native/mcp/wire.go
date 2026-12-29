package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"
)

// The helper's half of the wire. The format is written down once, at the head of
// public/electron/agent/pipeProtocol.js.

const (
	minVersion        = 1
	maxVersion        = 1
	maxFrame          = 256 * 1024
	maxHandshakeFrame = 4 * 1024
)

var (
	errTooLarge  = errors.New("frame too large")
	errBadFrame  = errors.New("bad frame")
	errNotThread = errors.New("the program on the pipe does not know the secret")
	errFull      = errors.New("too many connections")
	errHelperOld = errors.New("helper older than the app")
	errAppOld    = errors.New("app older than the helper")
)

// frame is every message of the wire in one struct; unknown fields are dropped on reading.
type frame struct {
	T          string          `json:"t"`
	Min        int             `json:"min,omitempty"`
	Max        int             `json:"max,omitempty"`
	V          int             `json:"v,omitempty"`
	Nonce      string          `json:"nonce,omitempty"`
	Mac        string          `json:"mac,omitempty"`
	Connection string          `json:"connection,omitempty"`
	Client     *client         `json:"client,omitempty"`
	Helper     string          `json:"helper,omitempty"`
	ID         string          `json:"id,omitempty"`
	Tool       string          `json:"tool,omitempty"`
	Args       json.RawMessage `json:"args,omitempty"`
	Chat       bool            `json:"chat,omitempty"`
	Asked      *asked          `json:"asked,omitempty"`
	Ask        *question       `json:"ask,omitempty"`
	Text       string          `json:"text,omitempty"`
	Data       json.RawMessage `json:"data,omitempty"`
	Error      bool            `json:"error,omitempty"`
	State      string          `json:"state,omitempty"`
	Code       string          `json:"code,omitempty"`
}

// question is what Thread wants to know from the user before a call, and asked what they said: "accept",
// "decline", "cancel", or "failed" when the AI app did not show it.
type question struct {
	Token   string `json:"token"`
	Message string `json:"message"`
}
type asked struct {
	Token  string `json:"token"`
	Action string `json:"action"`
}

// client is the AI app as it names itself.
type client struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

func encodeFrame(message frame, limit int) ([]byte, error) {
	var out bytes.Buffer
	out.Write(make([]byte, 4))
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(message); err != nil {
		return nil, err
	}
	out.Truncate(out.Len() - 1) // Encode ends with a newline
	if out.Len()-4 > limit {
		return nil, errTooLarge
	}
	binary.LittleEndian.PutUint32(out.Bytes(), uint32(out.Len()-4))
	return out.Bytes(), nil
}

func writeFrame(w io.Writer, message frame, limit int) error {
	data, err := encodeFrame(message, limit)
	if err != nil {
		return err
	}
	_, err = w.Write(data)
	return err
}

func readFrame(r io.Reader, limit int) (frame, error) {
	var message frame
	var head [4]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return message, err
	}
	size := binary.LittleEndian.Uint32(head[:])
	if size == 0 || size > uint32(limit) {
		return message, errBadFrame
	}
	body := make([]byte, size)
	if _, err := io.ReadFull(r, body); err != nil {
		return message, err
	}
	if json.Unmarshal(body, &message) != nil || message.T == "" {
		return message, errBadFrame
	}
	return message, nil
}

func proof(secret []byte, label string, min, max, v int, helperNonce, appNonce string) string {
	mac := hmac.New(sha256.New, secret)
	io.WriteString(mac, strings.Join([]string{label, strconv.Itoa(min), strconv.Itoa(max), strconv.Itoa(v), helperNonce, appNonce}, "\n"))
	return hex.EncodeToString(mac.Sum(nil))
}

func randomHex(size int) string {
	value := make([]byte, size)
	rand.Read(value) // never fails, see crypto/rand
	return hex.EncodeToString(value)
}

// handshake proves both sides and then, not before, says who is calling.
func handshake(rw io.ReadWriter, secret []byte, connection string, app client) error {
	nonce := randomHex(32)
	if err := writeFrame(rw, frame{T: "hello", Min: minVersion, Max: maxVersion, Nonce: nonce}, maxHandshakeFrame); err != nil {
		return err
	}
	answer, err := readFrame(rw, maxHandshakeFrame)
	if err != nil {
		return err
	}
	if answer.T == "bye" {
		// Not proven to come from Thread, so it only picks one of our own sentences.
		switch {
		case answer.Code == "full":
			return errFull
		case answer.Code == "version" && answer.Min > maxVersion:
			return errHelperOld
		case answer.Code == "version":
			return errAppOld
		}
		return errClosed
	}
	want := proof(secret, "thread-agent/app", minVersion, maxVersion, answer.V, nonce, answer.Nonce)
	if answer.T != "welcome" || answer.V < minVersion || answer.V > maxVersion ||
		len(answer.Nonce) != 64 || !hmac.Equal([]byte(answer.Mac), []byte(want)) {
		return errNotThread
	}
	return writeFrame(rw, frame{T: "open",
		Mac:        proof(secret, "thread-agent/helper", minVersion, maxVersion, answer.V, nonce, answer.Nonce),
		Connection: connection, Client: &app, Helper: helperVersion}, maxHandshakeFrame)
}
