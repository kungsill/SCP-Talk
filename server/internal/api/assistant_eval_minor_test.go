package api

import (
	"context"
	"testing"
)

// Review minor: an asker who is not a member (no role) gets no knowledge at
// all, rather than what a made-up asker would get.
func TestKnowledgeForNonMember(t *testing.T) {
	s := &Server{} // no database: nothing may be looked up
	ps, err := s.knowledgeFor(context.Background(), "org", asker{}, "ระเบียบการลา", false, false)
	if err != nil || len(ps) != 0 {
		t.Fatal(ps, err)
	}
}
