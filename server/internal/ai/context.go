package ai

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// A conversation keeps its context when the data level of its turns differs.
// SCP Talk keeps the local and the cloud AI's memories apart (Request.Session),
// so a follow-up decided turn by turn could land on the side that never heard
// the turn it follows ("ทำให้สั้นลงอีก" after a draft that went to Typhoon, 8
// Dec). Two things keep it together:
//   - the floor: once a conversation has carried internal data, its later turns
//     stay at that level, so they go where the earlier turns could go (and that
//     side's memory has them);
//   - the earlier turns: a follow-up is sent with the asker's earlier messages,
//     so even the other memory has what it needs.

// contextTurns: the asker's earlier turns that may be sent with a follow-up
// (never one that identifies a patient or holds personal data: those were
// refused and never sent), and the highest level among them, at most
// Internal.
func contextTurns(earlier []string) ([]string, Level) {
	var out []string
	floor := Level(0)
	for _, t := range earlier {
		t = strings.TrimSpace(t)
		if t == "" || Sensitive(t) {
			continue
		}
		a := Analyze(t)
		if a.Refusal != "" {
			continue
		}
		if a.Level > floor {
			floor = a.Level
		}
		out = append(out, t)
	}
	if floor > Internal {
		floor = Internal
	}
	return out, floor
}

// askWords: question words and endings, taken off before comparing a question
// with what the asker said earlier.
var askWords = regexp.MustCompile(`เท่าไหร่|เท่าไร|เท่าไหร|อะไร|ที่ไหน|ไหน|เมื่อไหร่|เมื่อไร|กี่|ยังไง|อย่างไร|ไหม|มั้ย|หรือเปล่า|หรือไม่|ใคร|ครับ|คะ|ค่ะ|นะ|จ๊ะ|[?？]`)

// FromConversation: the question asks about something the asker said earlier
// in the conversation ("ประชุมครั้งหน้าวันที่เท่าไร" after "ประชุมครั้งหน้า
// วันที่ 15 ธันวาคม"): most of what it asks about appears word for word in an
// earlier turn. Such a question is answered from the conversation, not
// refused for want of a document.
func FromConversation(question string, earlier []string) bool {
	stem := squash(askWords.ReplaceAllString(strings.ToLower(question), ""))
	n := utf8.RuneCountInString(stem)
	if n < 6 {
		return false
	}
	for _, t := range earlier {
		if common := longestCommon(stem, squash(t)); common >= 6 && common*10 >= n*6 {
			return true
		}
	}
	return false
}

// longestCommon: the length in runes of the longest run the two share.
func longestCommon(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	best := 0
	for i := 1; i <= len(ra); i++ {
		cur := make([]int, len(rb)+1)
		for j := 1; j <= len(rb); j++ {
			if ra[i-1] == rb[j-1] {
				cur[j] = prev[j-1] + 1
				if cur[j] > best {
					best = cur[j]
				}
			}
		}
		prev = cur
	}
	return best
}
