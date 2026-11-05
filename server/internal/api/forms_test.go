package api

import "testing"

func TestSurveyAnswersValidateTypesAndRejectNonFiniteNumbers(t *testing.T) {
	fields := []formField{{Key: "number", Label: "ตัวเลข", Type: "number", Required: true}, {Key: "money", Label: "เงิน", Type: "money"}, {Key: "shift", Label: "เวร", Type: "select", Options: []string{"เช้า", "บ่าย"}, Required: true}, {Key: "date", Label: "วันที่", Type: "date"}}
	for _, tc := range []struct {
		name   string
		values map[string]string
		valid  bool
	}{
		{"signed number", map[string]string{"number": "-2.5", "shift": "เช้า", "date": "2026-11-05"}, true},
		{"money", map[string]string{"number": "1", "money": "1,234.50", "shift": "บ่าย"}, true},
		{"missing", map[string]string{"shift": "เช้า"}, false},
		{"nan", map[string]string{"number": "NaN", "shift": "เช้า"}, false},
		{"infinity", map[string]string{"number": "+Inf", "shift": "เช้า"}, false},
		{"negative money", map[string]string{"number": "1", "money": "-1", "shift": "เช้า"}, false},
		{"invalid choice", map[string]string{"number": "1", "shift": "ดึก"}, false},
		{"invalid date", map[string]string{"number": "1", "shift": "เช้า", "date": "2026-02-30"}, false},
		{"unknown field", map[string]string{"number": "1", "shift": "เช้า", "hidden": "x"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result, err := validateSurveyAnswers(fields, tc.values)
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v error=%v", tc.valid, err)
			}
			if tc.name == "money" && result["money"] != "1234.5" {
				t.Fatalf("unexpected normalization: %s", result["money"])
			}
		})
	}
}

func TestSurveyCSVGuardsFormulaPrefixesAndKeepsOrdinaryThai(t *testing.T) {
	for _, value := range []string{"=1+1", "+SUM(A1)", "-1", "@cmd", "  =1+1", "\n=1+1", "\t=1+1", "\u00a0=1+1"} {
		if got := surveyCSV(value); got != "'"+value {
			t.Errorf("unsafe CSV %q => %q", value, got)
		}
	}
	if got := surveyCSV("คำตอบภาษาไทย, มีจุลภาค"); got != "คำตอบภาษาไทย, มีจุลภาค" {
		t.Fatal(got)
	}
}
