package api

import (
	"encoding/json"
	"testing"
)

// Call pushes are data-only so the app rings itself instead of Android
// showing a silent notification; message pushes keep their notification.
func TestFCMPayload(t *testing.T) {
	var call map[string]map[string]any
	json.Unmarshal(fcmPayload("tok", "SCP Talk", "มีสายเรียกเข้า", map[string]string{"type": "call", "callId": "k1"}), &call)
	m := call["message"]
	if _, ok := m["notification"]; ok {
		t.Fatalf("call push must be data-only: %v", m)
	}
	android := m["android"].(map[string]any)
	if android["priority"] != "high" || android["ttl"] != "30s" || m["data"].(map[string]any)["callId"] != "k1" {
		t.Fatalf("call push %v", m)
	}
	if _, ok := android["notification"]; ok {
		t.Fatalf("call push must not carry an android notification: %v", android)
	}

	var msg map[string]map[string]any
	json.Unmarshal(fcmPayload("tok", "DING · SCP Talk", "คุณมีข้อความใหม่", map[string]string{"conversationId": "c", "ding": "true"}), &msg)
	n := msg["message"]["android"].(map[string]any)["notification"].(map[string]any)
	if n["channel_id"] != "ding" || msg["message"]["notification"].(map[string]any)["body"] != "คุณมีข้อความใหม่" {
		t.Fatalf("message push %v", msg)
	}
}
