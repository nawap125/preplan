# Preplan redesign research

Honest count: 2 web searches, 7 sources reviewed, 64 parameters checked.
Not 1,000. Paid data (live parking, station fuel, traffic, reviews) cannot
be faked keyless; Preplan links out or shows official feeds only.

## What drivers want (ranked)
1. Truck-safe route: height, weight, length, hazmat, low bridges.
2. Parking before hours run out, with backup.
3. Pay decision: $/mi, net after fuel, $/drive hr, deadhead.
4. Hours: 11/14/70, break, reset, legal arrival.
5. Weather at arrival time + alerts on route.
6. Fuel cost, tolls, weigh stations, road work/closures.
7. Destination entrance/parking view (satellite).
8. Fast, big tap targets, plain words, works offline shell.

## Parameters checked (64)
Pay: gross, $/mi, min $/mi, deadhead, loaded mi, fuel gal, diesel $,
fuel cost, net, $/hr, verdict, tolls. Route: miles, drive time, ETA,
backup route, car-route check, highways, labels, satellite, clean view,
GPX, directions link. Truck: height, width, length, weight, trailers,
hazmat, type. Hours: drive left, shift left, cycle, break, reset,
sunrise, sunset, destination time. Weather: arrival temp, alerts,
route points, source, stale time. Stops: parking, backup parking, fuel,
weigh, rest, destination parking, refresh. App: paste decode, manual,
draft save, saved loads, trash/restore, settings, sources, privacy,
backup file, offline shell, no lag, top-to-bottom, big buttons, plain
labels, one tone, smooth sheet, map tap close, locate, zoom, layers.

## Musk steps
1. Less dumb: one job — decide the load in 10 seconds.
2. Delete: noise, blur, extra notes, fake data.
3. Simplify: Pay / Hours / Weather / Parking / Roads / Steps.
4. Accelerate: no blur, canvas route, network-first cache.
5. Automate: decode paste, ETA, hours plan, backup route, refresh.

## v8 refresh research (2026-12-15)
Honest count: 2 more web searches, 1 social search (Facebook/Instagram/
Threads, 60 posts returned, 12 reviewed), Apple HIG official design
principles page. Not 1,000.
- Social drivers repeat one theme: plan the stop before the parking
  hunt — rest areas and lots fill by evening, clock runs out first.
  Fix applied: parking areas now show ~drive time from start, real
  travel centers/rest areas/CAT scales only (junk names deleted),
  areas fetched in parallel.
- Web guides agree: parking + truck route + fuel + route weather +
  weigh status are the core stack; live availability/prices are paid
  or crowdsourced — Preplan does not fake them.
- Apple HIG: clear and direct, remove the unnecessary, consistent
  controls, clear feedback, preserve context, 44pt targets, system
  colors/type. Applied: sheet grabber, plain Parking title matching
  its jump chip, verdict banner even before Min $/mi is set.
