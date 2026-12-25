# LinkPedal
Solving Bike Commute

A bike and transit trip planner for Seattle. It tells a rider which station to ride to, how much climbing the train saves, and when to leave.

## Status
- [x] Routing engine: streets, hills, Link and bus schedules, live delays
- [ ] Answer card (web app): built, not yet used on a real trip
- [ ] Why this station
- [ ] Station trouble: elevators and crowding
- [ ] Ride only, and personal fit
- [ ] Beta

## Folders
- `engine/`: the routing engine, built on [OpenTripPlanner](https://www.opentripplanner.org/) 2.10.0
- `web/`: the phone web page and its small server. No packages to install.

## Run the engine
Needs a Mac with Homebrew and enough memory (tested with 16 GB). The data is about 900 MB and is not stored in this repo.

```bash
brew install openjdk@25 osmium-tool
```
```bash
engine/get-data.sh
```
```bash
engine/build.sh
```
```bash
engine/start.sh
```

Then open http://localhost:8080/ for the engine's own test map.

## Run the web app
Needs Node 24.2 or newer, and the engine running in another window.

```bash
cd web
```
```bash
npm run places
```
```bash
npm run map
```
```bash
npm start
```

`npm run places` builds the place search and `npm run map` builds the street map. Run both once, and again after new map data. Then open http://localhost:3000/. Run the tests with `npm test`.

The page only answers on your own computer by default. "Use my location" needs localhost or HTTPS. Searches and locations are not logged or stored on the server.

## What it does
- Search by place, address, street, corner, city or initials. Typos are fine. It uses OpenStreetMap data on your own computer.
- Your bike or an e-bike, and any mix of Train (Link, Sounder, streetcars), Bus and Boat (King County Water Taxi).
- A street map drawn from the same data, with no outside map service.
- Each block of a ride is graded: bike lane or path, quiet, or busy. Dark green is a bike lane or path, light green a quiet street, red a busy road, and a brown band means it isn't paved. Buses are yellow, trains blue.
- Change the places, bike, transit or time on the results page; it plans again by itself.
- One row for each way there, with its total time, arrival, uphill feet and a tiny hill line. The line shows only what you ride, with a gap where a train, bus or boat carries you, and all lines share one height scale. Tap it and the details open inside it.
- Each trip has its own page of steps: where you get on, how many stops, where you get off or change, and each turn of the ride.
- A hill chart with feet up and feet down, the hill a train or bus carries you over, and the uphill you save next to riding. Downhill never counts as saved.
- "Follow me" shows where you are and your next turn while the page is open.

## How a plan is chosen
- Times are weighed by how they feel: riding and waiting count 1.5 times, and each 100 ft of climbing adds 3 minutes. These are starting values, not tested with riders yet.
- An e-bike counts riding 1.2 times and 100 ft of climbing as half a minute.
- At most one transfer. With a transfer, stops are up to 15 minutes' ride away, or 30 when there is nothing closer. Without one, up to 30.
- A train, bus or boat is only offered if it saves 5 minutes, 100 ft of climbing or 15 minutes of riding, next to riding all the way and next to the top pick. On a hop of under 5 minutes, saving riding alone isn't enough. A trip with a transfer is dropped if either ride is under 3 minutes.
- "Leave in" includes 2 minutes to load the bike, and 2 more when there is no live time.
- "Live" shows only when the agency's data is 90 seconds old or less.

## Data sources
- Map: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Geofabrik](https://download.geofabrik.de/)
- Schedules: Sound Transit and King County Metro
- Live delays: Sound Transit and King County Metro
- Hills: U.S. Geological Survey 3D Elevation Program
