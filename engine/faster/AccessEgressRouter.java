package org.opentripplanner.routing.algorithm.raptoradapter.router.street;

import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import org.opentripplanner.framework.application.OTPRequestTimeoutException;
import org.opentripplanner.place.api.NearbyStop;
import org.opentripplanner.place.nearbystopfinder.NearbyStopFactory;
import org.opentripplanner.place.nearbystopfinder.StreetNearbyStopFinder;
import org.opentripplanner.routing.api.request.RouteRequest;
import org.opentripplanner.routing.linking.LinkingContext;
import org.opentripplanner.street.model.StreetMode;
import org.opentripplanner.street.model.edge.ExtensionRequestContext;
import org.opentripplanner.utils.collection.ListUtils;

/**
 * Takes the place of the engine's class of the same name (OpenTripPlanner 2.10.0): which stops can be reached from the start, and from the finish.
 * It finds the same ones, but when a question is asked again within seconds, the answer is still there. We ask for one trip several times, with
 * more and fewer transfers, and looking for the stops in reach is three quarters of the work each time.
 */
public class AccessEgressRouter {

  private static final int KEEP = 16; // answers
  private static final long KEEP_NANOS = 10_000_000_000L;

  private record Kept(long since, CompletableFuture<Collection<NearbyStop>> stops) {}

  private static final Map<List<Object>, Kept> kept = new LinkedHashMap<>();

  public static Collection<NearbyStop> findAccessEgresses(
    RouteRequest request, StreetMode mode, Collection<ExtensionRequestContext> contexts, AccessEgressType type, Duration limit, int maxStops, LinkingContext linking
  ) {
    OTPRequestTimeoutException.checkForTimeout();
    // A start or finish that is a stop itself holds places of this one request, so only plain places are kept.
    var atStop = NearbyStopFactory.nearbyStopsForTransitStopVerticesFiltered(type.isAccess() ? linking.fromStopVertices() : linking.toStopVertices(), type.isEgress(), request, mode);
    if (!atStop.isEmpty() || !contexts.isEmpty()) {
      return ListUtils.combine(atStop, find(request, mode, contexts, type, limit, maxStops, linking, atStop));
    }
    var p = request.preferences();
    // Everything that can change which stops are found or how. Not the number of transfers or how the trips are sorted afterwards.
    List<Object> question = List.of(
      type.isAccess() ? request.from() : request.to(), type, mode, limit, maxStops, request.dateTime(), request.arriveBy(), request.journey().wheelchair(),
      p.transit(), p.walk(), p.street(), p.wheelchair(), p.bike(), p.car(), p.scooter(), p.system()
    );
    var mine = new CompletableFuture<Collection<NearbyStop>>();
    CompletableFuture<Collection<NearbyStop>> other = null;
    synchronized (kept) {
      long now = System.nanoTime();
      kept.values().removeIf(k -> now - k.since > KEEP_NANOS);
      var old = kept.get(question);
      if (old != null) {
        other = old.stops;
      } else {
        if (kept.size() >= KEEP) {
          kept.remove(kept.keySet().iterator().next());
        }
        kept.put(question, new Kept(now, mine));
      }
    }
    if (other != null) {
      var stops = other.exceptionally(e -> null).join(); // someone else may be working it out right now
      return new ArrayList<>(stops != null ? stops : find(request, mode, contexts, type, limit, maxStops, linking, atStop));
    }
    try {
      mine.complete(find(request, mode, contexts, type, limit, maxStops, linking, atStop));
      return new ArrayList<>(mine.join());
    } catch (RuntimeException | Error e) {
      synchronized (kept) {
        kept.values().removeIf(k -> k.stops == mine);
      }
      mine.completeExceptionally(e);
      throw e;
    }
  }

  private static Collection<NearbyStop> find(
    RouteRequest request, StreetMode mode, Collection<ExtensionRequestContext> contexts, AccessEgressType type, Duration limit, int maxStops, LinkingContext linking, List<NearbyStop> atStop
  ) {
    var from = linking.findVertices(type.isAccess() ? request.from() : request.to());
    return StreetNearbyStopFinder.of(null)
      .withIgnoreVertices(atStop.stream().map(s -> s.state.getVertex()).collect(Collectors.toSet()))
      .withExtensionRequestContexts(contexts)
      .build()
      .findNearbyStops(from, request, mode, type.isEgress(), limit, maxStops);
  }
}
