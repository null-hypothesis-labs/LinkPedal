// Everything about the app that belongs to one city. CITY=san-francisco picks another one than Seattle.
// The page gets the same settings from the server, as /city.js. Schedules and live times are set in engine/.
import { join } from 'node:path';

export const CITIES = {
  seattle: {
    name: 'Seattle',
    state: ['wa', 'washington'], // left out of searches
    timeZone: 'America/Los_Angeles',
    centre: { lat: 47.61, lon: -122.33 }, // a search with no other hint looks closest to here
    box: { south: 47.4, north: 47.85, west: -122.46, east: -122.1 }, // the map we loaded
    walkOnly: [7 * 60, 20 * 60 + 30], // minutes of the day when paths where a bike must be walked are open: the Ballard Locks, with half an hour to get there
    transit: { train: 'Link light rail, Sounder and streetcars', bus: 'King County Metro', boat: 'King County Water Taxi' }, // what can be switched off, and what each covers
    services: { rail: 'Sounder', water: 'Water Taxi', 'st:tram': 'Link', 'st:metro': 'Link', tram: 'Streetcar', metro: 'Streetcar' },
    sharedBikes: 'https://data.lime.bike/api/partners/v2/gbfs/seattle/free_bike_status',
    alerts: { feed: 'st', url: 'https://s3.amazonaws.com/st-service-alerts-prod/alerts_pb.json' }, // elevators
    longestReach: 45, // minutes of riding to a station when nothing else works, by the engine's clock, which overstates hills. Its router-config.json has to allow it.
    stopSigns: 'kcm', // the feed whose stop numbers are printed on the stop
    ports: { page: 3000, engine: 8080 },
  },
  // Your own bike and BART. Muni, Lime and elevator outages aren't in yet.
  'san-francisco': {
    name: 'San Francisco',
    state: ['ca', 'california'],
    timeZone: 'America/Los_Angeles',
    centre: { lat: 37.779, lon: -122.418 },
    box: { south: 37.58, north: 37.95, west: -122.53, east: -122.04 }, // Millbrae to Richmond, and east to Walnut Creek and Hayward
    walkOnly: [0, 24 * 60], // no path with opening hours is known here
    transit: { train: 'BART' },
    services: { metro: 'BART' },
    longestReach: 75,
    credit: { name: 'BART', url: 'https://www.bart.gov/' }, // its license asks for this
    ports: { page: 3001, engine: 8081 },
  },
};

const id = process.env.CITY || 'seattle';
if (!Object.hasOwn(CITIES, id)) throw new Error(`No city called “${id}”. Pick one of: ${Object.keys(CITIES).join(', ')}`);
export const CITY = CITIES[id];

// Seattle's files sit at the top of each folder, and every other city has a folder of its own.
const web = join(import.meta.dirname, '..'), own = id === 'seattle' ? '' : id;
export const DATA = join(web, 'data', own);
export const ENGINE = join(web, '../engine', own);
export const MAP_FILE = join(ENGINE, `${id}.osm.pbf`);

// How long one degree east is here, in metres. Close enough across a whole city.
export const LON_M = Math.round((111320 * Math.cos((CITY.centre.lat * Math.PI) / 180)) / 1000) * 1000; // to the nearest 1,000: 75,000 in Seattle
