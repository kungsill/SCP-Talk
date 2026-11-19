package app

import "testing"

// The preview service never fetches from the hospital network.
func TestLinkPreviewRefusesLocal(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	for _, u := range []string{"http://127.0.0.1:8088/healthz", "http://192.168.220.193/", "http://localhost/"} {
		if st := bob.call("GET", "/api/v1/link-preview?url="+u, nil, nil); st != 400 {
			t.Errorf("%s: %d", u, st)
		}
	}
	// A public name that points at this machine is refused when connecting:
	// no preview, no content leaked.
	var p map[string]any
	if st := bob.call("GET", "/api/v1/link-preview?url=http://localtest.me:1/", nil, &p); st != 200 || p["title"] != nil {
		t.Errorf("rebinding name: %d %v", st, p)
	}
	if st := (&client{e: e}).call("GET", "/api/v1/link-preview?url=https://example.com/", nil, nil); st != 401 {
		t.Error("anonymous preview", st)
	}
}
