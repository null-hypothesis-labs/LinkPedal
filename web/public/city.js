// Everything about the app that belongs to one city. The server and the page both read it.
// The schedules, live feeds and map file of the same city are set in engine/.
export const CITY = {
  name: 'Seattle',
  state: ['wa', 'washington'], // left out of searches
  timeZone: 'America/Los_Angeles',
  centre: { lat: 47.61, lon: -122.33 }, // a search with no other hint looks closest to here
  box: { south: 47.4, north: 47.85, west: -122.46, east: -122.1 }, // the map we loaded
  walkOnly: [7 * 60, 20 * 60 + 30], // minutes of the day when paths where a bike must be walked are open: the Ballard Locks, with half an hour to get there
  sharedBikes: 'https://data.lime.bike/api/partners/v2/gbfs/seattle/free_bike_status',
  alerts: { feed: 'st', url: 'https://s3.amazonaws.com/st-service-alerts-prod/alerts_pb.json' }, // elevators
  stopSigns: 'kcm', // the feed whose stop numbers are printed on the stop
};
