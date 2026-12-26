package main

import "testing"

func TestWindowFitsItsScreen(t *testing.T) {
	small := rect{0, 0, 1024, 720}
	second := rect{-1920, 40, 0, 1080}
	cases := map[string]struct{ in, area, want rect }{
		"larger than the screen":  {middle(small, 1440, 900), small, small},
		"in the middle":           {middle(rect{0, 0, 1920, 1040}, 1440, 900), rect{0, 0, 1920, 1040}, rect{240, 70, 1680, 970}},
		"title bar above":         {rect{100, -50, 700, 400}, small, rect{100, 0, 700, 450}},
		"beyond the right bottom": {rect{900, 600, 1500, 1000}, small, rect{424, 320, 1024, 720}},
		"screen on the left":      {rect{-2000, 0, -1000, 600}, second, rect{-1920, 40, -920, 640}},
		"unknown screen":          {rect{5, 5, 50, 50}, rect{}, rect{5, 5, 50, 50}},
	}
	for name, c := range cases {
		if got := c.in.fit(c.area); got != c.want {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}
