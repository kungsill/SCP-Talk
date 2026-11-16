package auth

import "testing"

// withCheck appends the Thai national ID check digit to 12 digits.
func withCheck(d12 string) string {
	sum := 0
	for i := 0; i < 12; i++ {
		sum += int(d12[i]-'0') * (13 - i)
	}
	return d12 + string(rune('0'+(11-sum%11)%10))
}

func TestNationalID(t *testing.T) {
	id := withCheck("110170023070")
	if !ValidNationalID(id) {
		t.Fatalf("%s should be valid", id)
	}
	bad := id[:12] + string(rune('0'+(int(id[12]-'0')+1)%10))
	if ValidNationalID(bad) {
		t.Fatal("wrong check digit accepted")
	}
	for _, s := range []string{"", "123", "11017002307012", "abcdefghijklm"} {
		if ValidNationalID(s) {
			t.Fatalf("%q accepted", s)
		}
	}
	dashed := id[:1] + "-" + id[1:5] + "-" + id[5:10] + " " + id[10:12] + "-" + id[12:]
	if d, ok := NormalizeNationalID(" " + dashed + " "); !ok || d != id {
		t.Fatalf("normalize %q = %q %v", dashed, d, ok)
	}
	if _, ok := NormalizeNationalID("someone@scp.local"); ok {
		t.Fatal("email treated as national ID")
	}
	k1, k2 := LoginKey([]byte("key-a"), id), LoginKey([]byte("key-b"), id)
	if k1 == k2 || len(k1) != 64 || k1 == LoginKey([]byte("key-a"), bad) {
		t.Fatalf("login keys %s %s", k1, k2)
	}
	if k1 != LoginKey([]byte("key-a"), id) {
		t.Fatal("login key not stable")
	}
}
