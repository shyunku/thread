package main

import (
	"bytes"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

var testSecret, _ = hex.DecodeString(strings.Repeat("00112233445566778899aabbccddeeff", 2))

// The same numbers are in tests/agentPipe.test.cjs: both sides must agree with them.
func TestVector(t *testing.T) {
	helper, app := strings.Repeat("a1", 32), strings.Repeat("b2", 32)
	if got := proof(testSecret, "thread-agent/app", 1, 3, 2, helper, app); got != "f86af27ab19712ea2f352d4aada33b36a4340b19a1c6869dbdb9887541af63bc" {
		t.Error("app proof", got)
	}
	if got := proof(testSecret, "thread-agent/helper", 1, 3, 2, helper, app); got != "a9609c3694e92b6b417e8c9a7396380c2450fc2451b71c666d8b489c28ef0ac8" {
		t.Error("helper proof", got)
	}
	data, err := encodeFrame(frame{T: "check", ID: strings.Repeat("0f", 16)}, maxFrame)
	if err != nil || hex.EncodeToString(data) != "350000007b2274223a22636865636b222c226964223a223066306630663066306630663066306630663066306630663066306630663066227d" {
		t.Error("frame", hex.EncodeToString(data), err)
	}
}

func TestFrameLimits(t *testing.T) {
	if _, err := encodeFrame(frame{T: "result", Text: strings.Repeat("가", maxFrame/3)}, maxFrame); !errors.Is(err, errTooLarge) {
		t.Error("an oversized frame was encoded:", err)
	}
	for name, data := range map[string][]byte{
		"zero length": {0, 0, 0, 0}, "too long": {1, 0, 4, 0}, "not json": {1, 0, 0, 0, 'x'}, "no type": {2, 0, 0, 0, '{', '}'},
	} {
		if _, err := readFrame(bytes.NewReader(data), maxFrame); !errors.Is(err, errBadFrame) {
			t.Error(name, err)
		}
	}
	if _, err := readFrame(bytes.NewReader([]byte{9, 0, 0, 0, '{'}), maxFrame); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Error("cut off frame:", err)
	}
	got, err := readFrame(bytes.NewReader(append([]byte{34, 0, 0, 0}, `{"t":"result","later":[1],"v":999}`...)), maxFrame)
	if err != nil || got.T != "result" || got.V != 999 {
		t.Error("fields of a newer app must be ignored:", got, err)
	}
}

// The connection id must not leave before the other side has proven that it is Thread.
func TestHandshakeKeepsTheIDFromStrangers(t *testing.T) {
	stranger := bytes.Repeat([]byte{7}, 32)
	for name, test := range map[string]struct {
		answer func(hello frame) frame
		want   error
	}{
		"thread":                     {func(h frame) frame { return welcome(testSecret, h, 1) }, nil},
		"wrong secret":               {func(h frame) frame { return welcome(stranger, h, 1) }, errNotThread},
		"no proof":                   {func(h frame) frame { return frame{T: "welcome", V: 1, Nonce: strings.Repeat("b2", 32)} }, errNotThread},
		"echo":                       {func(h frame) frame { return h }, errNotThread},
		"version it was not offered": {func(h frame) frame { return welcome(testSecret, h, 2) }, errNotThread},
		"talked down":                {func(h frame) frame { h.Max = 9; return welcome(testSecret, h, 1) }, errNotThread},
		"full":                       {func(frame) frame { return frame{T: "bye", Code: "full"} }, errFull},
		"newer app":                  {func(frame) frame { return frame{T: "bye", Code: "version", Min: 2, Max: 3} }, errHelperOld},
		"older app":                  {func(frame) frame { return frame{T: "bye", Code: "version", Min: 0, Max: 0} }, errAppOld},
	} {
		t.Run(name, func(t *testing.T) {
			mine, theirs := net.Pipe()
			defer mine.Close()
			seen := make(chan string, 1)
			go func() {
				defer theirs.Close()
				hello, err := readFrame(theirs, maxHandshakeFrame)
				if err != nil {
					seen <- err.Error()
					return
				}
				writeFrame(theirs, test.answer(hello), maxHandshakeFrame)
				open, _ := readFrame(theirs, maxHandshakeFrame)
				seen <- open.Connection
			}()
			err := handshake(mine, testSecret, "connection-id-0001", client{Name: "test"})
			mine.Close()
			if !errors.Is(err, test.want) {
				t.Errorf("got %v, want %v", err, test.want)
			}
			if got := <-seen; (got != "") != (test.want == nil) {
				t.Errorf("the other side saw %q", got)
			}
		})
	}
}

func welcome(secret []byte, hello frame, v int) frame {
	nonce := strings.Repeat("b2", 32)
	return frame{T: "welcome", V: v, Nonce: nonce, Mac: proof(secret, "thread-agent/app", hello.Min, hello.Max, v, hello.Nonce, nonce)}
}

func TestEndpoint(t *testing.T) {
	secret := strings.Repeat("ab", 32)
	for text, ok := range map[string]bool{
		`{"pipe":"\\\\.\\pipe\\thread-agent-1","secret":"` + secret + `","later":{}}`: true,
		`{"pipe":"\\\\server\\pipe\\thread-agent-1","secret":"` + secret + `"}`:       false,
		`{"pipe":"\\\\.\\pipe\\..\\..\\C:\\x","secret":"` + secret + `"}`:             false,
		`{"pipe":"C:\\file","secret":"` + secret + `"}`:                               false,
		`{"pipe":"\\\\.\\pipe\\thread-agent-1","secret":"ab"}`:                        false,
		`{"pipe":"\\\\.\\pipe\\thread-agent-1"}`:                                      false,
		``:                                                                            false,
	} {
		folder := t.TempDir()
		os.WriteFile(filepath.Join(folder, "endpoint.json"), []byte(text), 0o600)
		if _, err := readEndpoint(folder); (err == nil) != ok {
			t.Errorf("%s: %v", text, err)
		}
	}
	if _, err := readEndpoint(t.TempDir()); err == nil {
		t.Error("no file, but an endpoint")
	}
}

func TestOnlyOurOwnPipes(t *testing.T) {
	for text, ok := range map[string]bool{
		"S-1-5-32-544":        true,  // administrators
		"S-1-1-0":             false, // everyone
		"S-1-5-21-1-2-3-1001": false, // another account
		"S-1-5-32-545":        false, // users
	} {
		sid, err := windows.StringToSid(text)
		if err != nil || ours(sid) != ok {
			t.Error(text, err)
		}
	}
	if ours(nil) {
		t.Error("a pipe without an owner")
	}
}
