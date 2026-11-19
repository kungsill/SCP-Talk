package app

import "testing"

// Accepting the terms records the version and time; an old version is refused;
// admins see how many accepted.
func TestTermsConsent(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	admin, org := setupOrg(e, bob)
	var info map[string]any
	bob.call("GET", "/api/v1/server-info", nil, &info)
	version, _ := info["termsVersion"].(string)
	if version == "" {
		t.Fatal("no terms version", info)
	}
	var me map[string]any
	bob.call("GET", "/api/v1/me", nil, &me)
	if me["termsVersion"] != nil {
		t.Fatal("accepted before reading", me)
	}
	if st := bob.call("POST", "/api/v1/me/terms", map[string]any{"version": "2000-01-01"}, nil); st != 409 {
		t.Fatal("old version accepted", st)
	}
	if st := bob.call("POST", "/api/v1/me/terms", map[string]any{"version": version}, &me); st != 200 || me["termsVersion"] != version || me["termsAcceptedAt"] == nil {
		t.Fatal("accept", st, me)
	}
	var stats map[string]any
	admin.call("GET", "/api/v1/orgs/"+org+"/stats", nil, &stats)
	if stats["termsAccepted"].(float64) != 1 || stats["members"].(float64) != 2 {
		t.Fatal("stats", stats["termsAccepted"], stats["members"])
	}
}
