package main

import "errors"

// What the helper says on its own. Every sentence goes to the model, which passes it on to the user:
// what happened, whether anything was changed, what to do. Thread's own states (locked, signed out,
// not allowed, busy) come from main as they are.
const (
	where = "설정 > 앱 연결 (Settings > App connections)"

	sayOff          = "Thread is not open on this PC, or app connections are turned off in it. Nothing was changed. Ask the user to open Thread and check " + where + ", then try again."
	saySlow         = "Thread did not answer in time. Nothing was changed. Try again in a moment."
	sayNotThread    = "Something other than Thread answered, so nothing was sent to it. Ask the user to close Thread completely and open it again."
	sayFull         = "Too many AI sessions are connected to Thread right now. Nothing was changed. Try again in a minute, or ask the user to close sessions they do not need."
	sayHelperOld    = "Thread was updated and this AI app still runs the old connector. Nothing was changed. Ask the user to restart this AI app."
	sayAppOld       = "The open Thread is older than this connector. Nothing was changed. Ask the user to update Thread, or to close it completely and open it again."
	sayNoConnection = "This connection has no valid ID, so Thread cannot tell who is asking. Ask the user to copy the command again from " + where + " in Thread and register it again."
	sayTooLong      = "This call is too long for Thread, so nothing was sent. Split it into several smaller calls."
	sayBadArguments = "The arguments must be one JSON object. Nothing was sent."
	sayBroken       = "The connection to Thread broke twice. Nothing was changed. Try again in a moment."

	sayTakenBack  = "The AI app took this call back before it was answered. Nothing was changed."
	sayMaybeDone  = "The AI app took this call back, but Thread may already have applied it. Read the tasks again first and retry only if the change is not there."
	sayApplied    = "This was applied, but the details were lost when the connection broke. Read the tasks again to see them. Do not repeat the change."
	sayMaybeLater = "Thread is still busy with this and may finish it later. Do not repeat it yet: read the tasks again first, and retry only if the change is not there."
	sayLost       = "The connection to Thread was lost before it answered, so it is not known whether this was applied. Once Thread answers again, read the tasks first and retry only if the change is not there."
	sayUnknown    = "The connection broke and Thread cannot tell right now whether this was applied (it may be locked). Read the tasks again first and retry only if the change is not there."
)

func sentence(err error) string {
	switch {
	case errors.Is(err, errSlow), errors.Is(err, errPending): // errPending: only for reading
		return saySlow
	case errors.Is(err, errUnsent), errors.Is(err, errTakenBack): // errTakenBack: only for reading
		return sayTakenBack
	case errors.Is(err, errNotThread):
		return sayNotThread
	case errors.Is(err, errFull):
		return sayFull
	case errors.Is(err, errHelperOld):
		return sayHelperOld
	case errors.Is(err, errAppOld):
		return sayAppOld
	case errors.Is(err, errTooLarge):
		return sayTooLong
	}
	return sayOff
}
