import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import type { LatLng } from '../lib/geo';

// Satellite imagery (free, no key). Only tile requests leave the browser —
// never an employee's position.
const TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const ATTRIBUTION = 'Esri, Maxar, Earthstar Geographics';
const THAILAND: LatLng = [15.87, 100.99];

interface Props {
  mode: 'circle' | 'polygon';
  polygon: LatLng[];
  center: LatLng | null;
  radiusM: number;
  me?: LatLng | null;
  editable: boolean;
  /** Polygon mode: a point was added or dragged. */
  onChange?: (poly: LatLng[]) => void;
  /** Circle mode: the map was clicked to move the centre. */
  onCenter?: (c: LatLng) => void;
  /** Move the view here when it changes (e.g. "use my current location"). */
  focus?: LatLng | null;
  className?: string;
}

const vertexIcon = L.divIcon({ className: 'area-vertex', iconSize: [16, 16] });

export function AreaMap({ mode, polygon, center, radiusM, me, editable, onChange, onCenter, focus, className }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const shapes = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);
  const sawMe = useRef(false);
  // Latest props for the map's own event handlers.
  const latest = useRef({ mode, polygon, editable, onChange, onCenter });
  latest.current = { mode, polygon, editable, onChange, onCenter };

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { center: THAILAND, zoom: 6, maxZoom: 19 });
    L.tileLayer(TILES, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(m);
    shapes.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => {
      const { mode, polygon, editable, onChange, onCenter } = latest.current;
      if (!editable) return;
      const p: LatLng = [Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))];
      fitted.current = true; // the person is drawing: never move the view under them
      if (mode === 'polygon' && polygon.length < 50) onChange?.([...polygon, p]);
      if (mode === 'circle') onCenter?.(p);
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = shapes.current;
    if (!m || !g) return;
    g.clearLayers();
    const style = { color: '#2563eb', weight: 3, fillOpacity: 0.15 };
    if (mode === 'polygon' && polygon.length > 0) {
      (polygon.length >= 3 ? L.polygon(polygon, style) : L.polyline(polygon, style)).addTo(g);
      if (editable) {
        polygon.forEach((p, i) => {
          const v = L.marker(p, { icon: vertexIcon, draggable: true, title: `จุดที่ ${i + 1}` }).addTo(g);
          v.on('dragend', () => {
            const ll = v.getLatLng();
            const next = [...latest.current.polygon];
            next[i] = [Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6))];
            latest.current.onChange?.(next);
          });
        });
      }
    }
    if (mode === 'circle' && center) {
      if (radiusM > 0) L.circle(center, { ...style, radius: radiusM }).addTo(g);
      L.circleMarker(center, { radius: 5, color: '#2563eb', fillOpacity: 1 }).addTo(g);
    }
    if (me) L.circleMarker(me, { radius: 8, color: '#fff', weight: 3, fillColor: '#16a34a', fillOpacity: 1 }).bindTooltip('ตำแหน่งของฉัน').addTo(g);

    // Frame the area once, when there is something to show — and once more
    // when the phone's position first arrives, so the person sees both.
    const firstFix = !editable && !!me && !sawMe.current;
    if (me) sawMe.current = true;
    if (!fitted.current || firstFix) {
      const pts: LatLng[] = mode === 'polygon' ? [...polygon] : center ? [center] : [];
      if (me) pts.push(me);
      if (pts.length > 1) {
        m.fitBounds(L.latLngBounds(pts), { padding: [24, 24], maxZoom: 18 });
        fitted.current = true;
      } else if (pts.length === 1) {
        m.setView(pts[0], 17);
        fitted.current = true;
      }
    }
  }, [mode, polygon, center, radiusM, me, editable]);

  useEffect(() => {
    if (focus && map.current) {
      map.current.setView(focus, 18);
      fitted.current = true;
    }
  }, [focus]);

  return <div ref={box} className={'area-map ' + (className ?? '')} role="application" aria-label="แผนที่พื้นที่ลงเวลา" />;
}
