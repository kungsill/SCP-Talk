package app

import "testing"

// Admins see how the organization uses SCP Talk; members cannot.
func TestOrgStats(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	admin, org := setupOrg(e, bob, carol)
	var g, d map[string]any
	bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ทีมพยาบาล", "memberIds": []string{carol.user["id"].(string)}}, &g)
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carol.user["id"]}, &d)
	for i, body := range []string{"หนึ่ง", "สอง", "สาม"} {
		bob.call("POST", "/api/v1/conversations/"+g["id"].(string)+"/messages", map[string]any{"type": "text", "body": body, "clientMsgId": "g" + string(rune('a'+i))}, nil)
	}
	carol.call("POST", "/api/v1/conversations/"+d["id"].(string)+"/messages", map[string]any{"type": "text", "body": "ส่วนตัว", "clientMsgId": "d1"}, nil)

	var st struct {
		Members       int `json:"members"`
		ActiveToday   int `json:"activeToday"`
		MessagesToday int `json:"messagesToday"`
		Days          []struct {
			Day      string `json:"day"`
			Messages int    `json:"messages"`
			Senders  int    `json:"senders"`
		} `json:"days"`
		TopGroups []struct {
			Name     string `json:"name"`
			Messages int    `json:"messages"`
		} `json:"topGroups"`
	}
	if code := admin.call("GET", "/api/v1/orgs/"+org+"/stats", nil, &st); code != 200 {
		t.Fatal("stats", code)
	}
	today := st.Days[len(st.Days)-1]
	if st.Members != 3 || st.ActiveToday != 3 || len(st.Days) != 14 || st.MessagesToday != 4 || today.Senders != 2 {
		t.Fatalf("stats %+v", st)
	}
	if len(st.TopGroups) != 1 || st.TopGroups[0].Name != "ทีมพยาบาล" || st.TopGroups[0].Messages != 3 {
		t.Fatalf("top groups %+v", st.TopGroups)
	}
	if code := bob.call("GET", "/api/v1/orgs/"+org+"/stats", nil, nil); code != 403 {
		t.Fatal("member saw stats", code)
	}
}
