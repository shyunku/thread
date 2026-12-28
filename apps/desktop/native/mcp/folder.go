package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/sys/windows"
)

const exeName = "thread-mcp.exe"

// closeFolder makes the agent folder (%LOCALAPPDATA%\Thread\agent) and lets nobody but this account,
// Windows and the administrators into it. Folders under %LOCALAPPDATA% may be open to other accounts:
// Codex lets its sandbox accounts change files there. They could read the secret in endpoint.json or put
// another program in this one's place, which the AI app would then run with all the user's rights.
//
// The folder above is closed too, because whoever may rename it can put another one in its place.
// Thread runs this before it puts the first file there and at every start.
func closeFolder(folder string) error {
	above := filepath.Dir(folder)
	if !filepath.IsAbs(folder) || !strings.HasPrefix(strings.ToLower(filepath.Base(above)), "thread") {
		return errors.New("not a folder of Thread") // %LOCALAPPDATA% itself must never end up here
	}
	if err := os.MkdirAll(above, 0o700); err != nil {
		return err
	}
	if _, err := closeTo(above); err != nil {
		return err
	}
	if err := os.Mkdir(folder, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	already, err := closeTo(folder)
	if err != nil {
		return err
	}
	// Nothing in there is needed but the helper, and that only if nobody else could touch it before.
	left, err := os.ReadDir(folder)
	if err != nil {
		return err
	}
	for _, entry := range left {
		path := filepath.Join(folder, entry.Name())
		keep := already && entry.Name() == exeName && entry.Type().IsRegular()
		if !keep && os.RemoveAll(path) == nil {
			continue
		}
		// The helper, or a copy that cannot go yet because an AI app runs it.
		if err := inherit(path); err != nil {
			return err
		}
	}
	return nil
}

var notes = regexp.MustCompile(`D:P(AI|AR)*`) // how the rights came about, not what they are

// closeTo gives the folder to this account and replaces all its rights in one step, so there is no
// moment in which it is more open than before. already: nothing was to be done.
func closeTo(folder string) (already bool, err error) {
	real := func() bool { info, err := os.Lstat(folder); return err == nil && info.IsDir() }
	if !real() {
		return false, errors.New("a link or a file is in the folder's place")
	}
	me, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return false, err
	}
	want, err := windows.SecurityDescriptorFromString(fmt.Sprintf("D:P(A;OICI;FA;;;%s)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)", me.User.Sid))
	if err != nil {
		return false, err
	}
	closed := func() bool {
		got, err := windows.GetNamedSecurityInfo(folder, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		return err == nil && real() && ownedByUs(folder) && notes.ReplaceAllString(got.String(), "D:P") == want.String()
	}
	if closed() {
		return true, nil
	}
	if err := setRights(folder, want, windows.PROTECTED_DACL_SECURITY_INFORMATION); err != nil {
		return false, err
	}
	if !closed() {
		return false, errors.New("the folder is still open to others")
	}
	return false, nil
}

// inherit leaves a file with the rights of its folder and nothing else.
func inherit(path string) error {
	none, err := windows.SecurityDescriptorFromString("D:")
	if err != nil {
		return err
	}
	return setRights(path, none, windows.UNPROTECTED_DACL_SECURITY_INFORMATION)
}

// setRights also makes this account the owner if another one is: an owner can always change the rights
// again. Where it is the owner already it may lack the right to become it, so that is not asked for.
func setRights(path string, from *windows.SECURITY_DESCRIPTOR, how windows.SECURITY_INFORMATION) error {
	rights, _, err := from.DACL()
	if err != nil || rights == nil { // no list at all would let everybody in
		return errors.New("no list of rights")
	}
	how |= windows.DACL_SECURITY_INFORMATION
	var owner *windows.SID
	if !ownedByUs(path) {
		me, err := windows.GetCurrentProcessToken().GetTokenUser()
		if err != nil {
			return err
		}
		owner = me.User.Sid
		how |= windows.OWNER_SECURITY_INFORMATION
	}
	return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, how, owner, nil, rights, nil)
}

func ownedByUs(path string) bool {
	info, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return false
	}
	owner, _, err := info.Owner()
	return err == nil && ours(owner)
}
