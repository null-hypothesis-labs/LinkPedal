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

The engine gets Lime's list through the web app, so Limes show up within a minute of both running. If the page isn't at http://localhost:3000, start the engine with `WEB=<its address> engine/start.sh`.

The page only answers on your own computer by default. "Use my location" needs localhost or HTTPS. Searches and locations are not logged or stored on the server.

## What it does
- Search by place, address, street, corner, city or initials. Typos are fine. It uses OpenStreetMap data on your own computer.
- Your bike, an e-bike or a Lime, and any mix of Train (Link, Sounder, streetcars), Bus and Boat (King County Water Taxi), with any number of transfers or at most 0, 1, 2 or 3.
- Lime (first version): walks you to a bike or scooter that is there now, on the street or at one of Lime's parking spots, keeps to Lime's no-riding and no-parking areas, and leaves it before you board, since shared bikes aren't allowed on trains and buses. It doesn't know prices, slow areas, or whether one will still be there.
- With Lime picked, the map circles each spot where a trip picks one up and shows the free Limes in it, updated every minute. The circle grows from 75 m to at most 500 m until it holds 2.
- A street map drawn from the same data, with no outside map service.
- Each block of a ride is graded: bike lane or path, quiet, or busy. Dark green is a bike lane or path, light green a quiet street, red a busy road, and a brown band means it isn't paved. Buses are yellow, trains blue.
- Change the places, bike, transit or time on the results page; it plans again by itself.
- One row for each way there, with its total time, arrival, uphill feet and a tiny hill line. The line shows only what you ride, with a gap where you walk or a train, bus or boat carries you, and all lines share one height scale. Tap it and the details open inside it.
- Each trip has its own page of steps: where you get on, how many stops, where you get off or change, and each turn of the ride.
- A ride of under 2 minutes between two buses or trains is shown as a change, not a ride. Its time still counts, and navigation still guides you there.
- A bar and a hill chart, both drawn to scale by time, with feet up, feet down and the hill a train or bus carries you over.
- "Start" guides you through the trip while the page is open: the next turn, when to wait, how many stops are left and where to get off, on screen and aloud. In the Link tunnel it goes by the clock. If you leave the route it finds a new way.

## How a plan is chosen
- Times are weighed by how they feel: riding and waiting count 1.5 times, and each 100 ft of climbing adds 3 minutes. These are starting values, not tested with riders yet.
- An e-bike counts riding 1.2 times, a Lime 1.5 times like walking, and both count 100 ft of climbing as half a minute. A hill alone is no reason to board, and nothing over one and a half times as long as riding is offered.
- A Lime is paid for while you ride and never loaded, so a trip that halves the time on it is offered too, even with a short hop by bus, if it takes at most 15 minutes longer door to door and arrives at most 30 minutes later. A Lime has to save at least 5 minutes over walking the same stretch, or the trip walks it, unless that walk is over 20 minutes. So with Lime picked you compare a Lime all the way with a bus or train you walk to, or ride a Lime to where it pays off.
- The engine slows an e-bike on hills almost like a bike with no motor, so 2 minutes come off for each 100 ft, down to an average of 12 mph. This is an estimate, not yet checked against real rides.
- Before a trip is shown, its first and last stops are compared with the other stops on the same bus or train. It gets on or off somewhere else if that saves at least a minute of time and effort without adding more than 2 minutes of riding, or any on a Lime. The stops where you change are the engine's choice.
- Transfers are unlimited unless you set a most. From the second one on, each extra transfer has to save 5 minutes, 100 ft of climbing or 15 minutes of riding, next to every trip with fewer. With transfers, stops are up to 15 minutes' ride away, or 30 when there is nothing closer. Without one, up to 30.
- A train, bus or boat is only offered if it saves 5 minutes, 100 ft of climbing or 15 minutes of riding, next to riding all the way and next to the top pick. On a hop of under 5 minutes, saving riding alone isn't enough. A trip with a transfer is dropped if any ride is under 3 minutes.
- "Leave in" includes a minute and a half of spare time to get from the street to the platform or stop. A change always leaves at least 2 minutes on top of the ride between stops. When one bus only changes its number, you stay on, and it isn't counted as a transfer.
- "Live" shows only when the agency's data is 90 seconds old or less.

## Data sources
- Map: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Geofabrik](https://download.geofabrik.de/)
- Schedules: Sound Transit and King County Metro
- Live delays: Sound Transit and King County Metro
- Hills: U.S. Geological Survey 3D Elevation Program
- Shared bikes and scooters: Lime's public feed for Seattle
