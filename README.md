# GLYDE Link
Solving Bike Commute

A bike and transit trip planner for Seattle, with a first version for the San Francisco Bay Area. It tells a rider which station to ride to, how much climbing the train saves, and when to leave.

## Status
- [x] Routing engine: streets, hills, Link and bus schedules, live delays
- [ ] Answer card (web app): built, not yet used on a real trip
- [ ] San Francisco: your own bike or e-bike with BART works, buses and ferries are missing
- [ ] Why this station
- [ ] Station trouble: elevators and crowding
- [ ] Ride only, and personal fit
- [ ] Beta

## Folders
- `engine/`: the routing engine, built on [OpenTripPlanner](https://www.opentripplanner.org/) 2.10.0
- `web/`: the phone web page and its small server. No packages to install.
- `ios/`: a small iPhone app around the page, for testing. It builds with Xcode 27.3 and runs in the Simulator. It also opens on a real iPhone, but hasn't guided a real trip yet.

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
npm run parking
```
```bash
npm run stations
```
```bash
npm start
```

`npm run places` builds the place search, `npm run map` the street map, `npm run parking` the list of bike parking and `npm run stations` the list of station entrances. Run all four once, and again after new map data. Then open http://localhost:3000/. Run the tests with `npm test`.

The engine gets Lime's list through the web app, so Limes show up within a minute of both running. If the page isn't at http://localhost:3000, start the engine with `WEB=<its address> engine/start.sh`.

The page only answers on your own computer by default. "Use my location" needs localhost or HTTPS. Searches and locations are not logged or stored on the server.

## Try it on a phone
With the phone and the computer on the same Wi-Fi, run this in `web/` instead of `npm start`:

```bash
npm run phone
```

Open the address it prints in the phone's browser. Everyone on that Wi-Fi can open it while it runs. Phones don't share their location with a page like this one, so "Use my location" and "Start" need the iPhone app.

For the app, open `ios/LinkPedal.xcodeproj` in Xcode 16 or newer. In the Simulator it finds the page by itself. On an iPhone, pick your own team under Signing, then type the address from `npm run phone` when it asks.

## What it does
- Search by place, address, street, corner, city or initials. Typos are fine. It uses OpenStreetMap data on your own computer. With a start picked, or your location allowed, each result shows how far it is in a straight line, nearest first. Enter takes the best match, which is the one marked.
- Your bike, an e-bike or a Lime, and any mix of Train (Link, Sounder, streetcars), Bus and Boat (King County Water Taxi), with any number of transfers or at most 0, 1, 2 or 3.
- Lime (first version): walks you to a bike or scooter that is there now, on the street or at one of Lime's parking spots, keeps to Lime's no-riding and no-parking areas, and leaves it before you board, since shared bikes aren't allowed on trains and buses. It doesn't know prices, slow areas, or whether one will still be there.
- With Lime picked, the map circles each spot where a trip picks one up and shows the free Limes in it, updated every minute. The circle grows from 75 m to at most 500 m until it holds 2.
- A street map drawn from the same data, with no outside map service.
- Each block of a ride is graded: bike lane or path, quiet, or busy. Dark green is a bike lane or path, light green a quiet street, red a busy road, and a brown band means it isn't paved. Buses are yellow, trains blue.
- Change the places, bike, transit or time on the results page; it plans again by itself.
- One row for each way there, with its total time, arrival, uphill feet and a tiny hill line. The line shows only what you ride, with a gap where you walk or a train, bus or boat carries you, and all lines share one height scale. Tap it and the details open inside it.
- With your own bike, up to 3 places to lock it within 400 m of the end, on the map and in the steps. The map knows where racks are, not whether one is free.
- A red "Elevator out" on a trip that gets on or off with a bike at a light rail platform named in Sound Transit's alerts. The alert can name both platforms when only one is affected, and the trip is still offered.
- Each trip has its own page of steps: where you get on, how many stops, where you get off or change, and each turn of the ride.
- A ride of under 2 minutes between two buses or trains is shown as a change, not a ride. Its time still counts, and navigation still guides you there.
- A bar and a hill chart, both drawn to scale by time, with feet up, feet down and the hill a train or bus carries you over.
- "Start" guides you through the trip while the page is open: the next turn, when to wait, how many stops are left and where to get off, on screen and aloud. In the Link tunnel it goes by the clock. If you leave the route it finds a new way.
- The start is your location unless you change it. The page asks the phone for it only when you plan a ride. Both boxes also offer "My location" and "Choose on the map", where you slide the map under a pin.
- "Recenter" brings the map back to your trip, or to you on a ride.
- The map turns with two fingers, or with the right mouse button. The compass turns it north again. On a ride, it switches between north up and the way you're going. After you look around, the map comes back to you by itself while you're cycling.
- It follows the changes between riding and transit. A Lime counts as parked once you stop and walk on, not while you're still looking for a spot. Then it points to a station entrance (the elevator, where the agency lists one and you have your own bike), waits with you, counts the stops, says which entrance to leave by, and ends at the bike racks. One button settles what a phone can't tell, like "Parked" or "On board".

## Putting it on a server

`deploy/send.sh` puts the Seattle app on an Ubuntu 24.04 server, or updates it there. Build everything on this computer first. The server needs 4 GB of memory, ports 80 and 443 open, and a domain that points at it. Tried on a server with 2 ARM cores and 4 GB: it gives the same trips as a Mac. With 40 people searching over two minutes, the main answer came in 2 seconds (5 at most). With 100 people over three minutes it took about 10 (20 at most). When 100 searched in the same second, all of them got their trip, but the last one waited 3 minutes. The flatter ways are looked for after that and show up later. When it is busy, people wait in line and see how many are ahead of them. It also locks the server down: only keys can sign in, and security updates install themselves (`deploy/lock.sh`).

```bash
deploy/send.sh ubuntu@203.0.113.5 example.com
```

Leave the domain out to try it privately first: the server runs the app, but only you can open it, over your own ssh connection (see the top of `deploy/send.sh`).

It installs Java, Node and [Caddy](https://caddyserver.com/), which gets the https certificate. The phone only shares its location over https. The trip engine can't be reached from outside, and no visits are logged.

## How a plan is chosen
- Times are weighed by how they feel: riding and waiting count 1.5 times, and each 100 ft of climbing adds 3 minutes. These are starting values, not tested with riders yet.
- An e-bike counts riding 1.2 times, a Lime 1.5 times like walking, and both count 100 ft of climbing as half a minute. A hill alone is no reason to board, and nothing over one and three quarter times as long as riding is offered.
- A Lime is paid for while you ride and never loaded, so a trip that halves the time on it is offered too, even with a short hop by bus, if it takes at most 15 minutes longer door to door and arrives at most 30 minutes later. A Lime has to save at least 5 minutes over walking the same stretch, or the trip walks it, unless that walk is over 20 minutes. So with Lime picked you compare a Lime all the way with a bus or train you walk to, or ride a Lime to where it pays off.
- The engine makes hills too slow: 4.6 minutes more for each 100 ft, next to about 1.5 on Google Maps for the same Seattle hills. So 2.6 minutes come off for each 100 ft on a bike and 2 on an e-bike, and no ride averages over 12 mph. This is an estimate, not yet checked against real rides.
- With one setting the engine misses flatter ways that take no longer, and it weighs feet climbed, not how steep they are. So for a ride on your own bike with 60 ft of climbing or more, `web/lib/gentle.mjs` also asks for eight other settings, streets around the steepest parts, and spots to each side of the ride. A way that is as quick and as calm but easier takes the ride's place. Another one gets its own line, marked "Less climbing" (at least 50 ft and 15% less) or "Less steep" (a hill of 8% or more, at least 2 to 3 points easier), if it adds at most 30% more time (or 6 minutes) and 0.3 miles on busy roads. Of 58 test rides in Seattle, 6 got a flatter main ride and 13 a second, easier way. The rest have none within those limits.
- `web/lib/trail.mjs` looks for a ride along a named trail, such as the Burke-Gilman, next to the direct one. It gets its own line when it puts half a mile more of the ride on paths, takes at most 6 minutes or 30% longer, climbs about as much and is no busier. On 41 test rides in Seattle, 8 got one.
- A less steep ride or an e-bike ride that goes around a block goes straight on instead, unless that puts it on a busy street for more than 800 feet extra.
- Your own bike ends at a rack within 90 m of the door, on the street beside it. Without one on the map, it ends at the street closest to the middle of the building.
- The short rides to and from a bus or train are checked for the same steep parts. An easier street replaces the steep one without a second line on the page, if it adds at most 2 minutes and still meets the bus or train. When that ride comes first, the trip leaves that much earlier. Of 63 bus and train trips on 40 real routes, 11 had a steep part and 3 got an easier street. For the other 8 no street close by was clearly easier within 2 minutes.
- A bike can be walked where riding isn't allowed if that saves enough time, such as across the Ballard Locks. They are open from 7 am to 9 pm, so from 8:30 pm it goes around.
- The pick comes first, then the other ways from best to worst. Another line that is at most 10 minutes behind the pick, in effort and in arrival, is listed too, in case the pick runs late.
- Before a trip is shown, its first and last stops are compared with the other stops on the same bus or train. It gets on or off somewhere else if that saves at least a minute of time and effort without adding more than 2 minutes of riding, or any on a Lime. A closer stop that gets you there as soon is never turned down for boarding earlier. The stops where you change are the engine's choice.
- When riding or walking there takes 7 minutes or less and is close to flat, no bus or train could pass the rules above, so none is looked for and the answer comes in about a tenth of a second for a bike. Up to 15 minutes, only the next hour is searched. With Lime picked and none around, a trip you can walk in 20 minutes is shown as a walk.
- Transfers are unlimited unless you set a most. From the second one on, each extra transfer has to save 5 minutes, 100 ft of climbing or 15 minutes of riding, next to every trip with fewer. With transfers, stops are up to 15 minutes' ride away, or 30 when there is nothing closer. Without one, up to 30.
- A train, bus or boat is only offered if it saves 5 minutes, 100 ft of climbing or 15 minutes of riding, next to riding all the way and next to the top pick. On a hop of under 5 minutes, saving riding alone isn't enough. A trip with a transfer is dropped if any ride is under 3 minutes.
- "Leave in" includes a minute and a half of spare time to get from the street to the platform or stop. A change always leaves at least 2 minutes on top of the ride between stops. When one bus only changes its number, you stay on, and it isn't counted as a transfer.
- "Live" shows only when the agency's data is 90 seconds old or less.

## San Francisco
The same commands with `CITY=san-francisco` in front. The data is about 900 MB more. The engine runs on port 8081 and the page on http://localhost:3001/, so both cities can run at once.

```bash
CITY=san-francisco engine/get-data.sh
```
```bash
CITY=san-francisco engine/build.sh
```
```bash
CITY=san-francisco engine/start.sh
```

Then in `web/`, also with `CITY=san-francisco` in front: `npm run places`, `npm run map`, `npm run parking`, `npm run stations` and `npm start`.

- It covers San Francisco, Oakland and Berkeley, from Millbrae to Richmond and east to Walnut Creek and Hayward.
- Your own bike or an e-bike, with BART only. No Muni, AC Transit, Caltrain, ferries, shared bikes or elevator outages yet.
- BART's download link gives the newest schedule, which can start weeks from now. Until then the page says it has no schedules for that date. The schedule for today is on [BART's developer page](https://www.bart.gov/schedules/developers/gtfs).
- `engine/san-francisco/fix-map.sh` opens stations that the map leaves closed to a bike. At Rockridge the elevator isn't on the map, so its place there is approximate.
- The engine's hill times are too slow here too, so when no station is close and the ride all the way takes over 90 minutes, it looks up to 75 engine minutes away.
- Checked with rides and walks between the street and the platforms of all 38 stations in that area, and 16 trips by bike and e-bike. Nobody has ridden one yet.

## Foot paths in Seattle
The engine keeps bikes off every foot path without a bike tag, so leaving an apartment complex or crossing a campus could take half a mile extra. `engine/seattle/open-paths.sh` opens paved ones when the map is fetched, since [Seattle allows bikes on sidewalks and public paths](https://seattle.gov/transportation/projects-and-programs/programs/bike-program/rules-of-the-road) if they yield to people walking. Paths marked "dismount" or private, unpaved ones and sidewalks beside a street stay closed. Of 52 test rides, 6 got easier, 1 slightly harder and 45 stayed the same.

The engine is told they are rougher than they are, so a ride stays on a calm street when that's about as short.

## Traffic lights
The engine makes a rider wait 15 seconds at every light on the map. A junction often has one for the road and one for each crosswalk, so riding straight through cost up to a minute, and rides went blocks around to miss it. `engine/one-light.sh` counts one light at each junction, in both cities. Together with new weights for calm streets, 40 rides across Seattle got shorter by 4.6 minutes on average on your own bike, with about as many miles on busy streets as before. Part of that is the wait that was counted twice, not a faster way. Nobody has timed these rides yet.

## Another city
The app's side is an entry in `web/lib/city.mjs`: name, time zone, map edges, what runs there and feeds. The engine's side is a case in `engine/get-data.sh` and a folder like `engine/san-francisco/` with the agencies in `build-config.json` and the live feeds in `router-config.json`. Bike share with docks isn't supported.

## Data sources
- Map: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Geofabrik](https://download.geofabrik.de/)
- Schedules: Sound Transit, King County Metro and [BART](https://www.bart.gov/schedules/developers/developer-license-agreement)
- Live delays: Sound Transit, King County Metro and BART
- Elevator outages: Sound Transit's public alerts
- Hills: U.S. Geological Survey 3D Elevation Program
- Shared bikes and scooters: Lime's public feed for Seattle
