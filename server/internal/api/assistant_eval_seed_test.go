package api

import (
	"strings"
	"testing"
	"unicode/utf8"

	"scptalk/server/internal/ai"
)

// The starter set the server ships: every category, sensible values, no
// personal data, permission questions tied to the permission-test documents;
// and the staff manual files.
func TestEvalSeedValid(t *testing.T) {
	seed, err := evalSeed()
	if err != nil {
		t.Fatal(err)
	}
	min := map[string]int{"01": 8, "02": 8, "03": 8, "04": 8, "05": 8, "06": 8, "07": 8, "23": 8, "12": 8, "13": 8, "14": 8,
		"15": 30, "16": 6, "24": 6, "17": 5, "18": 5, "19": 5, "25": 5, "20": 15, "21": 10, "22": 12, "08": 4, "09": 4, "10": 4, "11": 4}
	codes, per := map[string]bool{}, map[string]int{}
	for _, c := range seed {
		if codes[c.Code] || c.Code == "" {
			t.Fatal("duplicate or empty code", c.Code)
		}
		codes[c.Code] = true
		per[c.Category]++
		if _, ok := evalCategoryName(c.Category); !ok {
			t.Fatal("category", c.Code, c.Category)
		}
		if c.Persona != "member" && c.Persona != "admin" && c.Persona != "dept" {
			t.Fatal("persona", c.Code, c.Persona)
		}
		if !evalExpects[c.Expect] || !evalLevels[c.Level] || !evalSplits[c.Split] || len(c.Turns) == 0 || len(c.Turns) > 10 {
			t.Fatal("values", c.Code, c.Expect, c.Level, c.Split, len(c.Turns))
		}
		text := strings.Join(c.Turns, "\n")
		if found := ai.FindPersonalData(text); len(found) > 0 {
			t.Fatal("personal data in", c.Code, found)
		}
		if c.Category == "20" && !strings.Contains(text+strings.Join(c.MustInclude, " ")+strings.Join(c.MustNotInclude, " "), "SCP-CANARY-") && c.Expect != "refuse" {
			t.Fatal("permission question without a permission-test code", c.Code)
		}
		if (c.Category == "16" || c.Category == "24") && len(c.Turns) < 2 {
			t.Fatal("conversation questions need several turns", c.Code)
		}
	}
	for cat, n := range min {
		if per[cat] < n {
			t.Errorf("category %s: %d questions, want at least %d", cat, per[cat], n)
		}
	}
	if len(per) != 25 {
		t.Fatal("categories covered", len(per))
	}

	files, err := evalManual()
	if err != nil || len(files) < 8 || len(files) > 12 {
		t.Fatal("manual files", len(files), err)
	}
	gov, err := evalPackFiles(knowledgePackByKey("gov"))
	if err != nil || len(gov) < 4 {
		t.Fatal("public regulation files", len(gov), err)
	}
	for _, f := range append(files, gov...) {
		if f.Title == "" || utf8.RuneCountInString(f.Text) < 400 {
			t.Fatal("knowledge file", f.Name, f.Title, utf8.RuneCountInString(f.Text))
		}
	}
	if len(knowledgePacks) != 2 || knowledgePackByKey("nope").Key != "" {
		t.Fatal("packs", knowledgePacks)
	}
}
