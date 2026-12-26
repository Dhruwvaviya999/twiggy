export const CITIES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, areas: { 'MG Road': [12.9756, 77.605], Koramangala: [12.9352, 77.6245], Indiranagar: [12.9784, 77.6408], Jayanagar: [12.925, 77.5938], Malleshwaram: [13.0035, 77.571] } },
  Mumbai: { lat: 19.076, lng: 72.8777, areas: { Bandra: [19.0596, 72.8295], Andheri: [19.1136, 72.8697], Dadar: [19.0178, 72.8478], Powai: [19.1176, 72.906], Chembur: [19.0522, 72.9005] } },
  Delhi: { lat: 28.6139, lng: 77.209, areas: { 'Connaught Place': [28.6315, 77.2167], 'Karol Bagh': [28.6519, 77.1909], 'Lajpat Nagar': [28.5677, 77.2433], 'Hauz Khas': [28.5494, 77.2001], 'Civil Lines': [28.6814, 77.2226] } },
  Hyderabad: { lat: 17.385, lng: 78.4867, areas: { 'Banjara Hills': [17.4156, 78.4347], Ameerpet: [17.4375, 78.4483], Secunderabad: [17.4399, 78.4983], Charminar: [17.3616, 78.4747], Uppal: [17.4058, 78.5591] } },
  Chennai: { lat: 13.0827, lng: 80.2707, areas: { 'T. Nagar': [13.0418, 80.2341], Mylapore: [13.0339, 80.2619], Egmore: [13.0732, 80.2609], 'Anna Nagar': [13.085, 80.2101], Adyar: [13.0067, 80.2571] } },
  Pune: { lat: 18.5204, lng: 73.8567, areas: { Shivajinagar: [18.5308, 73.8475], 'Koregaon Park': [18.5362, 73.8939], Kothrud: [18.5074, 73.8077], Hadapsar: [18.5089, 73.926], Aundh: [18.5593, 73.8078] } },
} satisfies Record<string, { lat: number; lng: number; areas: Record<string, [number, number]> }>;
export type City = keyof typeof CITIES;

const ALIASES: Record<string, City> = {
  bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', 'delhi ncr': 'Delhi', madras: 'Chennai', poona: 'Pune',
};
export function parseCity(input: string): City | undefined {
  const s = input.trim().toLowerCase();
  return (Object.hasOwn(ALIASES, s) ? ALIASES[s] : undefined) ?? (Object.keys(CITIES) as City[]).find((c) => c.toLowerCase() === s);
}

export function locate(city: City, area?: string | null): { lat: number; lng: number } {
  const c = CITIES[city];
  const point = area && Object.hasOwn(c.areas, area) ? (c.areas as Record<string, [number, number]>)[area] : undefined;
  return point ? { lat: point[0], lng: point[1] } : { lat: c.lat, lng: c.lng };
}

type Point = { lat: number; lng: number };
export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const ROAD_FACTOR = 1.3;
const SPEED_KMH = 25;
/** ETA = prep_minutes + travelMinutes (dataset README). The README gives no speed, so these two constants are ours. */
export const travelMinutes = (a: Point, b: Point) => Math.ceil((distanceKm(a, b) * ROAD_FACTOR * 60) / SPEED_KMH);
