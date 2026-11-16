package geo

import (
	"math"
	"testing"
)

// A ~100 m × 100 m square around รพ.สีชมพู.
const cLat, cLng = 16.7970, 102.1872

func metersLat(m float64) float64 { return m / 111320 }
func metersLng(m float64) float64 { return m / (111320 * math.Cos(cLat*math.Pi/180)) }

func square() []Point {
	dy, dx := metersLat(50), metersLng(50)
	return []Point{{cLat + dy, cLng - dx}, {cLat + dy, cLng + dx}, {cLat - dy, cLng + dx}, {cLat - dy, cLng - dx}}
}

func TestContainsAndDistance(t *testing.T) {
	sq := square()
	if !Contains(sq, Point{cLat, cLng}) {
		t.Fatal("center should be inside")
	}
	out := Point{cLat, cLng + metersLng(100)} // 50 m beyond the east edge
	if Contains(sq, out) {
		t.Fatal("outside point reported inside")
	}
	if d := DistanceToEdgeM(sq, out); d < 45 || d > 55 {
		t.Fatalf("distance to edge = %.1f, want ~50", d)
	}
	edge := Point{cLat, cLng + metersLng(50)}
	if d := DistanceToEdgeM(sq, edge); d > 1 {
		t.Fatalf("point on edge is %.2f m away", d)
	}
}

func TestSelfIntersects(t *testing.T) {
	sq := square()
	if SelfIntersects(sq) {
		t.Fatal("square reported crossing")
	}
	bow := []Point{sq[0], sq[2], sq[1], sq[3]}
	if !SelfIntersects(bow) {
		t.Fatal("bow tie not detected")
	}
}

func TestValid(t *testing.T) {
	if err := Valid(square()); err != nil {
		t.Fatal(err)
	}
	sq := square()
	cases := map[string][]Point{
		"two points": sq[:2],
		"crossing":   {sq[0], sq[2], sq[1], sq[3]},
		"latitude":   {{91, 0}, {0, 1}, {1, 1}},
		"longitude":  {{0, 181}, {0, 1}, {1, 1}},
	}
	many := make([]Point, 51)
	for i := range many {
		a := float64(i) / 51 * 2 * math.Pi
		many[i] = Point{cLat + metersLat(100)*math.Sin(a), cLng + metersLng(100)*math.Cos(a)}
	}
	cases["51 points"] = many
	for name, poly := range cases {
		if Valid(poly) == nil {
			t.Errorf("%s accepted", name)
		}
	}
}
