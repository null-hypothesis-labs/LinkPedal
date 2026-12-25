# LinkPedal
Solving Bike Commute

A bike and transit trip planner for Seattle. It tells a rider which station to ride to, how much climbing the train saves, and when to leave.

## Status
- [x] Routing engine: streets, hills, Link and bus schedules, live delays
- [ ] Answer card (web app)
- [ ] Why this station
- [ ] Station trouble: elevators and crowding
- [ ] Ride only, and personal fit
- [ ] Beta

## Folders
- `engine/`: the routing engine, built on [OpenTripPlanner](https://www.opentripplanner.org/) 2.10.0
- `web/`: the web app (not started)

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

Then open http://localhost:8080/.

## Data sources
- Map: [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, through [Geofabrik](https://download.geofabrik.de/)
- Schedules: Sound Transit and King County Metro
- Live delays: Sound Transit and King County Metro
- Hills: U.S. Geological Survey 3D Elevation Program
