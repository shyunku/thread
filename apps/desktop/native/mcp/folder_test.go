package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var everyone, _ = windows.StringToSid("S-1-1-0")

// asOutsider runs do with only what Everyone may do. Windows then checks every access twice, for this
// account and for Everyone, and allows what both may: the nearest to a second account without one.
func asOutsider(t *testing.T, do func()) {
	t.Helper()
	var mine, less, thread windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_DUPLICATE|windows.TOKEN_QUERY|windows.TOKEN_ASSIGN_PRIMARY, &mine); err != nil {
		t.Fatal(err)
	}
	defer mine.Close()
	only := windows.SIDAndAttributes{Sid: everyone}
	const withoutPrivileges = 1
	if ok, _, err := windows.NewLazySystemDLL("advapi32.dll").NewProc("CreateRestrictedToken").Call(uintptr(mine), withoutPrivileges,
		0, 0, 0, 0, 1, uintptr(unsafe.Pointer(&only)), uintptr(unsafe.Pointer(&less))); ok == 0 {
		t.Fatal(err)
	}
	defer less.Close()
	if err := windows.DuplicateTokenEx(less, windows.TOKEN_IMPERSONATE|windows.TOKEN_QUERY, nil, windows.SecurityImpersonation, windows.TokenImpersonation, &thread); err != nil {
		t.Fatal(err)
	}
	defer thread.Close()
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := windows.SetThreadToken(nil, thread); err != nil {
		t.Fatal(err)
	}
	defer windows.RevertToSelf()
	do()
}

func giveRights(t *testing.T, path, sddl string) {
	t.Helper()
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		t.Fatal(err)
	}
	rights, _, _ := sd.DACL()
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, rights, nil); err != nil {
		t.Fatal(err)
	}
}

// openToAll is a folder like %LOCALAPPDATA% on a PC with Codex: another account may change what is in it.
func openToAll(t *testing.T) string {
	root := t.TempDir()
	giveRights(t, root, "D:P(A;OICI;FA;;;"+me(t)+")(A;OICI;0x1301bf;;;WD)")
	return root
}

func me(t *testing.T) string {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	return user.User.Sid.String()
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestCloseFolder(t *testing.T) {
	above := filepath.Join(openToAll(t), "Thread 한글")
	folder := filepath.Join(above, "agent")
	exe, endpoint := filepath.Join(folder, exeName), filepath.Join(folder, "endpoint.json")

	// Another account was there first: it made the folder, put its program in and kept rights of its own.
	asOutsider(t, func() {
		if err := os.MkdirAll(folder, 0o700); err != nil {
			t.Fatal("the outsider of this test cannot do what it should:", err)
		}
		os.WriteFile(exe, []byte("planted"), 0o600)
		os.WriteFile(filepath.Join(folder, "version.dll"), []byte("planted"), 0o600)
	})
	giveRights(t, folder, "D:P(A;OICI;FA;;;"+me(t)+")(A;OICI;FA;;;WD)")
	if err := closeFolder(folder); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(folder); len(left) != 0 {
		t.Error("still there:", left)
	}

	write(t, exe, "the real one")
	write(t, endpoint, "secret")
	asOutsider(t, func() {
		for what, err := range map[string]error{
			"list the folder":         second(os.ReadDir(folder)),
			"read the secret":         second(os.ReadFile(endpoint)),
			"change the helper":       os.WriteFile(exe, []byte("planted"), 0o600),
			"delete the helper":       os.Remove(exe),
			"add a file":              os.WriteFile(filepath.Join(folder, "version.dll"), nil, 0o600),
			"put another folder here": os.Rename(folder, folder+"2"),
			"or one above":            os.Rename(above, above+"2"),
		} {
			if err == nil {
				t.Error("another account can", what)
			}
		}
	})

	// The next start keeps the helper and nothing else.
	if err := closeFolder(folder); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(folder); len(left) != 1 || left[0].Name() != exeName {
		t.Error("left:", left)
	}
}

// Outside the user's own folders this account is often only the owner, without the right to become it.
func TestCloseFolderWithFewRights(t *testing.T) {
	root := t.TempDir()
	giveRights(t, root, "D:P(A;OICI;0x1301bf;;;AU)")
	folder := filepath.Join(root, "Thread", "agent")
	for range 2 {
		if err := closeFolder(folder); err != nil {
			t.Fatal(err)
		}
		write(t, filepath.Join(folder, exeName), "x")
	}
	asOutsider(t, func() {
		if second(os.ReadDir(folder)) == nil {
			t.Error("still open")
		}
	})
}

func second[T any](_ T, err error) error { return err }

func TestCloseFolderRefuses(t *testing.T) {
	root := t.TempDir()
	for _, folder := range []string{filepath.Join(root, "agent"), `Thread\agent`, root} {
		if closeFolder(folder) == nil {
			t.Error("closed", folder)
		}
	}
	// A junction somebody else made can be pointed elsewhere later.
	above, elsewhere := filepath.Join(root, "Thread"), filepath.Join(root, "elsewhere")
	os.Mkdir(above, 0o700)
	os.Mkdir(elsewhere, 0o700)
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", filepath.Join(above, "agent"), elsewhere).CombinedOutput(); err != nil {
		t.Fatal(err, string(out))
	}
	if closeFolder(filepath.Join(above, "agent")) == nil {
		t.Error("a junction was taken for the folder")
	}
}

// A copy that an AI app runs cannot be deleted. It must not stop Thread, nor stay open to others.
func TestCloseFolderWithARunningHelper(t *testing.T) {
	folder := filepath.Join(openToAll(t), "Thread", "agent")
	os.MkdirAll(folder, 0o700)
	self, _ := os.Executable()
	program, _ := os.ReadFile(self)
	exe := filepath.Join(folder, exeName)
	write(t, exe, string(program))
	giveRights(t, exe, "D:P(A;;FA;;;"+me(t)+")(A;;FA;;;WD)")
	running := exec.Command(exe, "-test.run", "TestSleep")
	running.Env = append(os.Environ(), "THREAD_TEST_SLEEP=1")
	if err := running.Start(); err != nil {
		t.Fatal(err)
	}
	defer running.Wait()
	defer running.Process.Kill()
	if err := closeFolder(folder); err != nil {
		t.Fatal(err)
	}
	asOutsider(t, func() {
		if os.Rename(exe, exe+"2") == nil || second(os.ReadFile(exe)) == nil {
			t.Error("the running copy is still open to others")
		}
	})
	if err := os.Rename(exe, exe+".old"); err != nil {
		t.Error("Thread cannot put it aside:", err)
	}
}

func TestSleep(t *testing.T) {
	if os.Getenv("THREAD_TEST_SLEEP") != "" {
		time.Sleep(time.Minute)
	}
}
