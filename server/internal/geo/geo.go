// Package geo answers "is this phone inside the clock-in area?" for small
// areas (a hospital campus). Points are projected onto a flat plane around
// the area, which is accurate to well under a metre at this scale.
package geo

import (
	"errors"
	"math"
)

type Point struct{ Lat, Lng float64 }

const metersPerDegLat = 111320.0

// project returns x (east) and y (north) in metres relative to origin.
func project(origin, p Point) (x, y float64) {
	return (p.Lng - origin.Lng) * metersPerDegLat * math.Cos(origin.Lat*math.Pi/180), (p.Lat - origin.Lat) * metersPerDegLat
}

// Contains reports whether p lies inside the polygon (ray casting).
func Contains(poly []Point, p Point) bool {
	in := false
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		xi, yi := project(p, poly[i])
		xj, yj := project(p, poly[j])
		if (yi > 0) != (yj > 0) && 0 < xi+(0-yi)*(xj-xi)/(yj-yi) {
			in = !in
		}
	}
	return in
}

// DistanceToEdgeM is the distance in metres from p to the polygon's boundary.
func DistanceToEdgeM(poly []Point, p Point) float64 {
	best := math.Inf(1)
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		ax, ay := project(p, poly[j])
		bx, by := project(p, poly[i])
		best = math.Min(best, segmentDistance(ax, ay, bx, by))
	}
	return best
}

// segmentDistance is the distance from the origin to segment a–b.
func segmentDistance(ax, ay, bx, by float64) float64 {
	dx, dy := bx-ax, by-ay
	t := 0.0
	if l := dx*dx + dy*dy; l > 0 {
		t = math.Max(0, math.Min(1, -(ax*dx+ay*dy)/l))
	}
	return math.Hypot(ax+t*dx, ay+t*dy)
}

// SelfIntersects reports whether any two non-adjacent edges cross.
func SelfIntersects(poly []Point) bool {
	n := len(poly)
	if n < 4 {
		return false
	}
	o := poly[0]
	xy := make([][2]float64, n)
	for i, p := range poly {
		x, y := project(o, p)
		xy[i] = [2]float64{x, y}
	}
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			if j == i+1 || (i == 0 && j == n-1) {
				continue // neighbours share a corner
			}
			if crosses(xy[i], xy[(i+1)%n], xy[j], xy[(j+1)%n]) {
				return true
			}
		}
	}
	return false
}

func cross(o, a, b [2]float64) float64 {
	return (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0])
}

func crosses(p1, p2, q1, q2 [2]float64) bool {
	d1, d2 := cross(q1, q2, p1), cross(q1, q2, p2)
	d3, d4 := cross(p1, p2, q1), cross(p1, p2, q2)
	return (d1 > 0) != (d2 > 0) && (d3 > 0) != (d4 > 0) && d1 != 0 && d2 != 0 && d3 != 0 && d4 != 0
}

// Valid checks a clock-in boundary drawn by an administrator.
func Valid(poly []Point) error {
	if len(poly) < 3 || len(poly) > 50 {
		return errors.New("ขอบเขตต้องมี 3–50 จุด")
	}
	for _, p := range poly {
		if math.IsNaN(p.Lat) || math.IsNaN(p.Lng) || math.Abs(p.Lat) > 90 || math.Abs(p.Lng) > 180 {
			return errors.New("พิกัดของขอบเขตไม่ถูกต้อง")
		}
	}
	if SelfIntersects(poly) {
		return errors.New("เส้นขอบเขตตัดกันเอง กรุณาวาดใหม่")
	}
	return nil
}
