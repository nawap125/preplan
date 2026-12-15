// Standalone replacement for @hatch/space-sdk/map (MapViewer), built on
// Leaflet + keyless OpenStreetMap/Esri tiles. Same props the app already
// passes: places, GeoJSON line overlays, baseStyle, center/zoom,
// onSelectPlace(null) for a plain map tap, and a DOM marker factory.
// Satellite works here (Esri World Imagery) — unlike the Muse map.
import { useEffect, useRef } from "react";
import L from "leaflet";

export interface MapViewerPlace {
  label: string;
  lat: number;
  lng: number;
}

interface Overlay {
  id: string;
  data: {
    type: string;
    geometry: { type: string; coordinates: Array<[number, number]> };
  };
  layers: Array<{
    paint?: Record<string, unknown>;
  }>;
}

// Keyless only: no API key, no account. CARTO basemaps now watermark
// "API KEY REQUIRED" without a key, so they are deleted, not configured.
//
// Highways highlighted + state/city names in every style except one:
// "grayscale" is the Clean style — light gray base + highlighted
// highways/shields only, no state or city names, route stands out.
// Esri reference overlays (keyless) supply what the plain bases lack:
// World_Transportation = highways/roads/shields, World_Boundaries_
// and_Places = state + city names. The dark-gray reference layer was
// deleted: its labels were faint and state names were missing.
// className filters (theme.css) boost highway color / label contrast.
interface TileCfg {
  url: string;
  attribution: string;
  maxZoom: number;
  className?: string;
}
const esri = (service: string) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/${service}/MapServer/tile/{z}/{y}/{x}`;
const OSM: TileCfg = {
  url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
  className: "preplan-tiles-boost",
};
const HIGHWAYS: TileCfg = {
  url: esri("Reference/World_Transportation"),
  attribution: "",
  maxZoom: 19,
  className: "preplan-tiles-highways",
};
const LABELS: TileCfg = {
  url: esri("Reference/World_Boundaries_and_Places"),
  attribution: "",
  maxZoom: 19,
};
const TILES: Record<string, TileCfg[]> = {
  // OSM already names states/cities; boost makes highways pop.
  light: [OSM],
  dark: [
    {
      url: esri("Canvas/World_Dark_Gray_Base"),
      attribution: "Esri, HERE, Garmin, FAO, NOAA, USGS",
      maxZoom: 16,
    },
    HIGHWAYS,
    LABELS,
  ],
  // Clean: no state/city names, highways still highlighted.
  grayscale: [
    {
      url: esri("Canvas/World_Light_Gray_Base"),
      attribution: "Esri, HERE, Garmin, FAO, NOAA, USGS",
      maxZoom: 16,
    },
    HIGHWAYS,
  ],
  satellite: [
    {
      url: esri("World_Imagery"),
      attribution: "Esri, Maxar, Earthstar Geographics",
      maxZoom: 19,
    },
    HIGHWAYS,
    LABELS,
  ],
};

export function MapViewer(props: {
  places: MapViewerPlace[];
  overlays?: Overlay[];
  baseStyle?: string;
  center?: { lat: number; lng: number };
  zoom?: number;
  onSelectPlace?: (index: number | null) => void;
  onUnavailable?: () => void;
  className?: string;
  marker?: (place: MapViewerPlace, index: number) => HTMLElement;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const tileRef = useRef<L.LayerGroup | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  // Create once.
  useEffect(() => {
    if (!hostRef.current || mapRef.current) return;
    try {
      const map = L.map(hostRef.current, {
        zoomControl: true,
        attributionControl: true,
        worldCopyJump: true,
        // Smooth on iPhone: no tile fade / zoom animation repaint,
        // canvas route line, tiles load when movement settles.
        fadeAnimation: false,
        zoomAnimation: false,
        markerZoomAnimation: false,
        preferCanvas: true,
      });
      map.zoomControl.setPosition("topright");
      // Bottom-left: bottom-right collides with the zoom rail when the
      // sheet lifts it, and with the round + button when closed.
      map.attributionControl.setPosition("bottomleft");
      map.attributionControl.setPrefix(false);
      map.setView([40, -100], 4);
      map.on("click", () => propsRef.current.onSelectPlace?.(null));
      layerRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      // Leaflet needs a size recalc after the sheet layout settles.
      const t = setTimeout(() => map.invalidateSize(), 60);
      return () => {
        clearTimeout(t);
        map.remove();
        mapRef.current = null;
      };
    } catch {
      propsRef.current.onUnavailable?.();
    }
  }, []);

  const style = props.baseStyle ?? "light";
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    hostRef.current?.classList.toggle("preplan-gray", style === "grayscale");
    const layers = TILES[style] ?? TILES.light!;
    if (tileRef.current) tileRef.current.remove();
    const group = L.layerGroup();
    for (const cfg of layers) {
      L.tileLayer(cfg.url, {
        attribution: cfg.attribution,
        maxZoom: cfg.maxZoom,
        className: cfg.className,
        keepBuffer: 1,
        updateWhenIdle: true,
        updateWhenZooming: false,
      }).addTo(group);
    }
    tileRef.current = group.addTo(map);
    layerRef.current?.eachLayer((layer) => (layer as L.Path).bringToFront?.());
    group.eachLayer((layer) => (layer as L.TileLayer).bringToBack());
  }, [style]);

  const placesKey = JSON.stringify(props.places);
  const overlaysKey = JSON.stringify(props.overlays ?? []);
  const centerKey = props.center ? `${props.center.lat},${props.center.lng}` : "";
  useEffect(() => {
    const map = mapRef.current;
    const group = layerRef.current;
    if (!map || !group) return;
    group.clearLayers();
    const { places, overlays, marker, center, zoom } = propsRef.current;

    for (const overlay of overlays ?? []) {
      const coords = overlay.data.geometry.coordinates.map(
        ([lng, lat]) => [lat, lng] as [number, number],
      );
      if (coords.length < 2) continue;
      for (const layer of overlay.layers) {
        const paint = layer.paint ?? {};
        L.polyline(coords, {
          color: String(paint["line-color"] ?? "#007aff"),
          weight: Number(paint["line-width"] ?? 5),
          opacity: Number(paint["line-opacity"] ?? 1),
          dashArray: Array.isArray(paint["line-dasharray"])
            ? (paint["line-dasharray"] as number[]).join(" ")
            : undefined,
          lineCap: "round",
          lineJoin: "round",
          interactive: false,
          smoothFactor: 2,
        }).addTo(group);
      }
    }

    places.forEach((place, index) => {
      const el = marker
        ? marker(place, index)
        : (() => {
            const d = document.createElement("div");
            d.textContent = String(index + 1);
            return d;
          })();
      const icon = L.divIcon({
        html: el,
        className: "preplan-marker",
        iconSize: undefined,
        iconAnchor: [el.offsetWidth / 2 || 19, 13],
      });
      L.marker([place.lat, place.lng], { icon, title: place.label })
        .on("click", () => propsRef.current.onSelectPlace?.(index))
        .addTo(group);
    });

    if (center) {
      map.setView([center.lat, center.lng], zoom ?? map.getZoom());
    } else if (places.length > 0) {
      const bounds = L.latLngBounds(places.map((p) => [p.lat, p.lng] as [number, number]));
      for (const overlay of overlays ?? []) {
        for (const [lng, lat] of overlay.data.geometry.coordinates) {
          bounds.extend([lat, lng]);
        }
      }
      map.fitBounds(bounds, { padding: [56, 56], maxZoom: 12 });
    }
    // placesKey/overlaysKey/centerKey capture the meaningful changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placesKey, overlaysKey, centerKey, props.zoom]);

  return <div ref={hostRef} className={props.className} style={{ background: "var(--bg)" }} />;
}
