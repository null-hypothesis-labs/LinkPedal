// Takes the place of the engine's class of the same name, so that bike searches look the right way. engine/start.sh puts it first.
// An A* search needs a guess, never too high, of what is left to the finish. The engine guesses with a straight line on a perfect trail, so in a hilly city it
// searches most of the map for every ride. Here a quick sweep goes backwards from the finish first, over a small copy of the map with only streets and their
// costs, and writes down what is really left from each corner. Only some turns and the stairs are missing from that, so the engine's own search goes nearly straight there.
// The sweep is led by landmarks: how far every corner is to and from a few corners at the edges of town. If B is 10 from a landmark and A is 30 from it, then A to
// B is at least 20. No guess is ever too high, so the best way stays the best way; the search only skips streets that can't be on it.
package org.opentripplanner.street.search;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.stream.DoubleStream;
import java.util.stream.IntStream;
import org.opentripplanner.astar.spi.RemainingWeightHeuristic;
import org.opentripplanner.street.geometry.SphericalDistanceLibrary;
import org.opentripplanner.street.model.StreetMode;
import org.opentripplanner.street.model.VehicleRoutingOptimizeType;
import org.opentripplanner.street.model.edge.Edge;
import org.opentripplanner.street.model.edge.FreeEdge;
import org.opentripplanner.street.model.edge.StreetEdge;
import org.opentripplanner.street.model.edge.TemporaryEdge;
import org.opentripplanner.street.model.vertex.IntersectionVertex;
import org.opentripplanner.street.model.vertex.TemporaryVertex;
import org.opentripplanner.street.model.vertex.Vertex;
import org.opentripplanner.street.search.intersection_model.IntersectionTraversalCalculator;
import org.opentripplanner.street.search.request.StreetSearchRequest;
import org.opentripplanner.street.search.state.State;
import org.opentripplanner.street.search.state.VehicleRentalState;
import org.opentripplanner.street.service.StreetLimitationParametersService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class EuclideanRemainingWeightHeuristic implements RemainingWeightHeuristic<State> {

  private final StreetLimitationParametersService limits;
  private double lat, lon, perMetre, perMetreOnFoot;
  private boolean arriveBy;
  // Only for a bike of one's own, going forward in time.
  private Landmarks marks;
  private int[] goals;
  private Landmarks.Costs costs;
  private Landmarks.Left left;

  public EuclideanRemainingWeightHeuristic() {
    this(StreetLimitationParametersService.DEFAULT);
  }

  public EuclideanRemainingWeightHeuristic(StreetLimitationParametersService limits) {
    this.limits = limits;
  }

  public void initialize(Set<Vertex> toVertices, StreetSearchRequest request) {
    Vertex goal = toVertices.iterator().next();
    arriveBy = request.arriveBy();
    perMetre = cheapest(request);
    var walk = request.walk();
    perMetreOnFoot = (walk.reluctance() / walk.speed()) * mix(limits.getBestWalkSafety(), walk.safetyFactor());
    Vertex at = goal;
    if (goal.getDegreeIn() == 1 && goal.getIncoming().iterator().next() instanceof FreeEdge free) at = free.getFromVertex();
    lat = at.getLat();
    lon = at.getLon();

    marks = null;
    left = null;
    var bike = request.bike();
    if (request.mode() != StreetMode.BIKE || arriveBy || bike.optimizeType() != VehicleRoutingOptimizeType.TRIANGLE) return;
    // Pushing the bike has to cost at least this much more than riding it, and the bike be at least this fast, or the guess could be too high.
    if (bike.speed() < Landmarks.SPEED || (bike.walking().reluctance() / bike.walking().speed()) / (bike.reluctance() / bike.speed()) < Landmarks.PUSHING) return;
    var ready = Landmarks.get(goal);
    if (ready == null) return;
    goals = ready.near(toVertices, true);
    if (goals == null) return;
    double each = bike.reluctance() / bike.speed();
    var mix = bike.optimizeTriangle();
    costs = new Landmarks.Costs(new double[] { mix.time() * each, mix.slope() * each, mix.safety() * each }, each, bike.walking().reluctance() / bike.walking().speed(),
      15 * bike.reluctance(), 15 * bike.walking().reluctance(), bike.walking().mountDismountCost().toSeconds());
    marks = ready;
  }

  @Override
  public double estimateRemainingWeight(State s) {
    Vertex v = s.getVertex();
    double metres = SphericalDistanceLibrary.fastDistance(v.getLat(), v.getLon(), lat, lon);
    boolean onFoot = arriveBy
      ? s.getVehicleRentalState() == VehicleRentalState.BEFORE_RENTING
      : s.isVehicleParked() || s.getVehicleRentalState() == VehicleRentalState.HAVE_RENTED;
    double straight = metres * (onFoot ? perMetreOnFoot : perMetre);
    if (marks == null) return straight;
    if (left == null) left = marks.sweep(v, goals, costs);
    return Math.max(straight, left.atLeast(v));
  }

  // The engine's own guess, as it was.
  private double cheapest(StreetSearchRequest request) {
    StreetMode mode = request.mode();
    double least = Double.MAX_VALUE;
    if (mode.includesDriving()) least = Math.min(least, 1.0 / limits.maxCarSpeed());
    if (mode.includesBiking()) {
      var b = request.bike();
      least = Math.min(least, (b.reluctance() / b.speed()) * safest(b.optimizeType(), b.optimizeTriangle() == null ? 0 : b.optimizeTriangle().safety()));
    }
    if (mode.includesScooter()) {
      var b = request.scooter();
      least = Math.min(least, (b.reluctance() / b.speed()) * safest(b.optimizeType(), b.optimizeTriangle() == null ? 0 : b.optimizeTriangle().safety()));
    }
    if (mode.includesWalking()) {
      var w = request.walk();
      least = Math.min(least, (w.reluctance() / w.speed()) * mix(limits.getBestWalkSafety(), w.safetyFactor()));
    }
    return least;
  }

  private double safest(VehicleRoutingOptimizeType type, double safety) {
    return switch (type) {
      case SHORTEST_DURATION, FLAT_STREETS -> 1;
      case SAFE_STREETS -> limits.getBestBikeSafety();
      case TRIANGLE -> mix(limits.getBestBikeSafety(), safety);
    };
  }

  private static double mix(double factor, double share) {
    return 1 + (factor - 1) * share;
  }

  // The tables: for every corner, what it costs at least to get to and from each landmark, once for time, once for slope and once for safety.
  // The cost of a street is a mix of those three, so the same mix of the three guesses is never too high.
  static final class Landmarks {

    static final double PUSHING = 3, SPEED = 4.4;
    private static final double LIGHT = 15 * SPEED; // the engine counts 15 seconds for a traffic light, so this many metres of riding
    private static final int MARKS = 8, KINDS = 3, WIDTH = MARKS * KINDS * 2, FEWEST = 5000, FEW = 2;
    private static final Logger LOG = LoggerFactory.getLogger("GLYDE Link landmarks");
    private static volatile Landmarks ready;
    private static boolean working;

    private final Vertex[] all;
    private final Vertex[] slots; // corner to its number, by identity
    private final int[] numbers;
    private final float[] table;
    // The streets into each corner: where from, metres for time, slope and safety, metres to push, the lights, and the easiest turn at the end, in metres.
    private int[] first, ends;
    private float[] ride, push, turn, turnOnFoot;
    private byte[] lights;
    private final ConcurrentLinkedQueue<Search> searches = new ConcurrentLinkedQueue<>();

    // Made once, in the background, from the first bike search. Until then the engine's own guess is used.
    static Landmarks get(Vertex from) {
      if (ready == null) start(from);
      return ready;
    }

    private static synchronized void start(Vertex from) {
      if (working || ready != null) return;
      working = true;
      var thread = new Thread(() -> {
        try {
          long began = System.nanoTime();
          Landmarks made = make(from);
          if (made != null) {
            ready = made;
            LOG.info("Ready in {} s", (System.nanoTime() - began) / 1_000_000_000);
          }
        } catch (RuntimeException | OutOfMemoryError e) {
          LOG.warn("Couldn't be made, so bike searches stay slow: {}", e.toString());
          return; // and isn't tried again
        }
        synchronized (Landmarks.class) { working = false; }
      }, "landmarks");
      thread.setDaemon(true);
      thread.start();
    }

    private Landmarks(List<Vertex> corners) {
      all = corners.toArray(Vertex[]::new);
      int size = Integer.highestOneBit(all.length * 2) * 2;
      slots = new Vertex[size];
      numbers = new int[size];
      for (int n = 0; n < all.length; n++) {
        int i = spot(all[n]);
        while (slots[i] != null) i = (i + 1) & (size - 1);
        slots[i] = all[n];
        numbers[i] = n;
      }
      table = new float[all.length * WIDTH];
    }

    private int spot(Vertex v) {
      int h = System.identityHashCode(v);
      return (h ^ (h >>> 15)) & (slots.length - 1);
    }

    private int number(Vertex v) {
      for (int i = spot(v); slots[i] != null; i = (i + 1) & (slots.length - 1)) if (slots[i] == v) return numbers[i];
      return -1;
    }

    // What a street costs this rider: a metre of each kind, a metre of pushing, and a traffic light on the bike and on foot, and getting off or back on.
    record Costs(double[] share, double each, double pushing, double light, double lightOnFoot, double getOff) {}

    // A start or finish is mostly a spot along a street, put there for this search only. So these are the corners a ride must come through to get there.
    int[] near(Set<Vertex> spots, boolean into) {
      var found = new ArrayList<Integer>();
      var seen = new ArrayList<>(spots);
      for (int i = 0; i < seen.size(); i++) {
        int n = number(seen.get(i));
        if (n >= 0) found.add(n);
        else for (Edge e : into ? seen.get(i).getIncoming() : seen.get(i).getOutgoing()) {
          Vertex next = into ? e.getFromVertex() : e.getToVertex();
          if (!seen.contains(next)) seen.add(next);
        }
        if (seen.size() > 60) return null;
      }
      return found.isEmpty() ? null : found.stream().mapToInt(Integer::intValue).toArray();
    }

    // At least what it costs to get from one corner to another. Even columns are the way to a landmark, odd ones the way from it.
    private float between(int from, int to, int column) {
      float a = table[from * WIDTH + column], b = table[to * WIDTH + column], most = (column & 1) == 0 ? a - b : b - a;
      return most > 0 && most < Float.POSITIVE_INFINITY ? most : 0; // where there is no way, it isn't a number or is no use
    }

    private double between(int from, int to, int[][] best, double[] share) {
      double sum = 0;
      for (int kind = 0; kind < KINDS; kind++) {
        if (share[kind] == 0) continue;
        float most = 0;
        for (int column : best[kind]) most = Math.max(most, between(from, to, column));
        sum += most * share[kind];
      }
      return sum * 0.9999; // these are short numbers, so leave room for rounding
    }

    // For each kind, the few landmarks that say the most about this ride.
    private int[][] best(int from, int to) {
      int[][] best = new int[KINDS][];
      for (int kind = 0; kind < KINDS; kind++) {
        int first = kind * MARKS * 2;
        best[kind] = IntStream.range(first, first + MARKS * 2).boxed()
          .sorted(Comparator.comparingDouble(column -> -between(from, to, column))).limit(FEW).mapToInt(Integer::intValue).toArray();
      }
      return best;
    }

    // What is left from the corners around the way, and at least how much from the rest.
    final class Left {

      private final int[] starts, goals;
      private final double[] share;
      private int[][] best;
      private Vertex[] corners = new Vertex[1024];
      private float[] costs = new float[1024];
      private int size;
      private double done; // every way through a corner that isn't here costs at least this much from start to finish

      private Left(int[] starts, int[] goals, double[] share) {
        this.starts = starts;
        this.goals = goals;
        this.share = share;
        best = best(starts == null ? goals[0] : starts[0], goals[0]);
      }

      private double fromStart(int n) {
        double least = Double.MAX_VALUE;
        for (int start : starts) least = Math.min(least, between(start, n, best, share));
        return least;
      }

      private void add(Vertex v, float cost) {
        if (size * 2 >= corners.length) {
          Vertex[] oldCorners = corners;
          float[] oldCosts = costs;
          corners = new Vertex[oldCorners.length * 4];
          costs = new float[corners.length];
          size = 0;
          for (int i = 0; i < oldCorners.length; i++) if (oldCorners[i] != null) add(oldCorners[i], oldCosts[i]);
        }
        int i = place(v);
        if (corners[i] == null) size++;
        corners[i] = v;
        costs[i] = cost;
      }

      private int place(Vertex v) {
        int h = System.identityHashCode(v), i = (h ^ (h >>> 15)) & (corners.length - 1);
        while (corners[i] != null && corners[i] != v) i = (i + 1) & (corners.length - 1);
        return i;
      }

      private boolean covers(int[] starts) {
        for (int start : starts) if (corners[place(all[start])] == null) return false;
        return true;
      }

      double atLeast(Vertex v) {
        int i = place(v);
        if (corners[i] == v) return costs[i] * 0.9999;
        int n = number(v);
        if (n < 0) return 0;
        double least = Double.MAX_VALUE;
        for (int goal : goals) least = Math.min(least, between(n, goal, best, share));
        return done == 0 ? least : Math.max(least, (done - fromStart(n)) * 0.9999);
      }
    }

    // Where a sweep began, and by which costs.
    private record Finish(List<Integer> goals, List<Double> share, double pushing, double light, double lightOnFoot, double getOff) {}

    private record Kept(Finish finish, Left left) {}

    private static final int KEEP = 1_500_000; // corners in all the sweeps that are kept, about 40 MB
    private final ArrayDeque<Kept> kept = new ArrayDeque<>();

    Left sweep(Vertex from, int[] goals, Costs costs) {
      int[] starts = near(Set.of(from), false);
      var left = new Left(starts, goals, costs.share);
      if (starts == null) return left;
      // One trip tries many rides that end at the same spot. What is left from a corner to there is the same for all of them, so they share a sweep.
      // It is right for any start. It only has to have come by this one, or it says too little.
      var finish = new Finish(IntStream.of(goals).boxed().toList(), DoubleStream.of(costs.share).boxed().toList(), costs.pushing, costs.light, costs.lightOnFoot, costs.getOff);
      synchronized (kept) {
        for (var old : kept) if (old.finish.equals(finish) && old.left.covers(starts)) return old.left;
      }
      Search search = searches.poll();
      if (search == null) search = new Search(all.length);
      search.sweep(this, left, costs);
      searches.add(search);
      synchronized (kept) {
        kept.addFirst(new Kept(finish, left));
        int corners = 0;
        for (var each = kept.iterator(); each.hasNext(); ) if ((corners += each.next().left.size) > KEEP) each.remove();
      }
      return left;
    }

    private static Landmarks make(Vertex from) {
      var all = new ArrayList<Vertex>();
      var seen = Collections.newSetFromMap(new IdentityHashMap<Vertex, Boolean>());
      var next = new ArrayDeque<Vertex>(List.of(from));
      seen.add(from);
      while (!next.isEmpty()) {
        Vertex v = next.poll();
        if (!(v instanceof TemporaryVertex)) all.add(v);
        for (Edge e : v.getOutgoing()) if (seen.add(e.getToVertex())) next.add(e.getToVertex());
        for (Edge e : v.getIncoming()) if (seen.add(e.getFromVertex())) next.add(e.getFromVertex());
      }
      if (all.size() < FEWEST) return null; // started on an island
      seen = null;
      var marks = new Landmarks(all);
      int count = all.size();

      int[] first = new int[count + 1], ends = new int[1 << 20];
      float[][] costs = new float[KINDS][1 << 20];
      var kept = new ArrayList<Edge>();
      int edges = 0;
      for (int n = 0; n < count; n++) {
        first[n] = edges;
        for (Edge e : all.get(n).getOutgoing()) {
          if (e instanceof TemporaryEdge) continue;
          int to = marks.number(e.getToVertex());
          if (to < 0) continue;
          double[] cost = costOf(e);
          if (cost == null) continue;
          if (edges == ends.length) {
            ends = Arrays.copyOf(ends, edges * 2);
            for (int k = 0; k < KINDS; k++) costs[k] = Arrays.copyOf(costs[k], edges * 2);
          }
          ends[edges] = to;
          for (int k = 0; k < KINDS; k++) costs[k][edges] = (float) cost[k];
          kept.add(e);
          edges++;
        }
      }
      first[count] = edges;
      // The same streets, turned around.
      int[] backFirst = new int[count + 1], backEnds = new int[edges], backEdge = new int[edges];
      for (int e = 0; e < edges; e++) backFirst[ends[e] + 1]++;
      for (int n = 0; n < count; n++) backFirst[n + 1] += backFirst[n];
      int[] fill = Arrays.copyOf(backFirst, count);
      for (int n = 0; n < count; n++) for (int e = first[n]; e < first[n + 1]; e++) {
        int i = fill[ends[e]]++;
        backEnds[i] = n;
        backEdge[i] = e;
      }
      marks.first = backFirst;
      marks.ends = backEnds;
      marks.keep(kept, backEdge);
      kept = null;

      var search = new Search(count);
      int middle = middle(all, first);
      float[] out = search.run(middle, first, ends, null, costs[0]).clone(), in = search.run(middle, backFirst, backEnds, backEdge, costs[0]).clone();
      int joined = 0;
      for (int n = 0; n < count; n++) if (out[n] < Float.POSITIVE_INFINITY && in[n] < Float.POSITIVE_INFINITY) joined++;
      if (joined < FEWEST) return null;
      double midLat = all.get(middle).getLat(), midLon = all.get(middle).getLon(), narrow = Math.cos(Math.toRadians(midLat));
      for (int m = 0; m < MARKS; m++) {
        double angle = (2 * Math.PI * m) / MARKS, far = -Double.MAX_VALUE;
        int mark = middle;
        for (int n = 0; n < count; n++) {
          if (out[n] == Float.POSITIVE_INFINITY || in[n] == Float.POSITIVE_INFINITY) continue;
          Vertex v = all.get(n);
          double way = (v.getLat() - midLat) * Math.sin(angle) + (v.getLon() - midLon) * narrow * Math.cos(angle);
          if (way > far) { far = way; mark = n; }
        }
        for (int k = 0; k < KINDS; k++) {
          int column = k * MARKS * 2 + m * 2;
          float[] to = search.run(mark, backFirst, backEnds, backEdge, costs[k]);
          for (int n = 0; n < count; n++) marks.table[n * WIDTH + column] = to[n];
          float[] away = search.run(mark, first, ends, null, costs[k]);
          for (int n = 0; n < count; n++) marks.table[n * WIDTH + column + 1] = away[n];
        }
      }
      LOG.info("{} corners, {} streets", count, edges);
      return marks;
    }

    private void keep(List<Edge> streets, int[] order) {
      ride = new float[order.length * KINDS];
      push = new float[order.length];
      turn = new float[order.length];
      turnOnFoot = new float[order.length];
      lights = new byte[order.length];
      for (int i = 0; i < order.length; i++) {
        if (!(streets.get(order[i]) instanceof StreetEdge s)) continue;
        boolean rides = s.canTraverse(TraverseMode.BICYCLE);
        ride[i * KINDS] = rides ? (float) s.getEffectiveBikeDistance() : Float.POSITIVE_INFINITY;
        ride[i * KINDS + 1] = (float) s.getEffectiveBikeDistanceForWorkCost();
        ride[i * KINDS + 2] = (float) s.getEffectiveBicycleSafetyDistance();
        push[i] = s.canTraverse(TraverseMode.WALK) ? (float) s.getEffectiveBikeDistance() : Float.POSITIVE_INFINITY;
        turn[i] = easiestTurn(s, TraverseMode.BICYCLE);
        turnOnFoot[i] = easiestTurn(s, TraverseMode.WALK);
        if (s.getFromVertex() instanceof IntersectionVertex v && !v.inferredFreeFlowing()) lights[i] = (byte) ((v.hasCyclingTrafficLight() ? 1 : 0) + (v.hasWalkingTrafficLight() ? 2 : 0));
      }
    }

    // Every ride has to turn at least this much at the end of this street, unless it stops there. The engine lets nobody turn around.
    private static float easiestTurn(StreetEdge street, TraverseMode mode) {
      if (!(street.getToVertex() instanceof IntersectionVertex v)) return 0;
      double least = Double.POSITIVE_INFINITY, wait = v.inferredFreeFlowing() ? 0 : (mode == TraverseMode.WALK ? v.hasWalkingTrafficLight() : v.hasCyclingTrafficLight()) ? 15 : 0;
      for (Edge e : v.getOutgoing()) {
        if (e instanceof TemporaryEdge) continue;
        if (!(e instanceof StreetEdge next)) return 0;
        if (next.isReverseOf(street) || !next.canTraverse(mode)) continue;
        least = Math.min(least, IntersectionTraversalCalculator.DEFAULT.computeTraversalDuration(v, street, next, mode, 1, 1) - wait);
      }
      return (float) Math.max(0, least);
    }

    // The corner with streets that is closest to the average of them all.
    private static int middle(List<Vertex> all, int[] first) {
      double lat = 0, lon = 0, best = Double.MAX_VALUE;
      for (Vertex v : all) { lat += v.getLat() / all.size(); lon += v.getLon() / all.size(); }
      int found = 0;
      for (int n = 0; n < all.size(); n++) {
        double off = Math.hypot(all.get(n).getLat() - lat, all.get(n).getLon() - lon);
        if (off < best && first[n + 1] - first[n] >= 3) { best = off; found = n; }
      }
      return found;
    }

    // Metres, as the engine counts them for time, slope and safety, with the traffic light at the start of the street. Turns and stairs only add to it. Null: no bike gets through, not even pushed.
    private static double[] costOf(Edge e) {
      if (!(e instanceof StreetEdge s)) return new double[KINDS];
      boolean ride = s.canTraverse(TraverseMode.BICYCLE), push = s.canTraverse(TraverseMode.WALK);
      if (!ride && !push) return null;
      boolean counts = s.getFromVertex() instanceof IntersectionVertex v && !v.inferredFreeFlowing();
      double wait = counts && ((IntersectionVertex) s.getFromVertex()).hasCyclingTrafficLight() ? LIGHT : 0, time = s.getEffectiveBikeDistance();
      double pushed = push ? time * PUSHING + (counts && ((IntersectionVertex) s.getFromVertex()).hasWalkingTrafficLight() ? LIGHT : 0) : Double.POSITIVE_INFINITY;
      if (!ride) return new double[] { pushed, pushed, pushed };
      return new double[] { Math.min(time + wait, pushed), Math.min(s.getEffectiveBikeDistanceForWorkCost() + wait, pushed), Math.min(s.getEffectiveBicycleSafetyDistance() + wait, pushed) };
    }

    // Dijkstra on plain arrays, and the same led by the landmarks.
    private static final class Search {


      private final float[] cost;
      private float[] real, ahead; // for the sweep, where cost is what the queue goes by: the cost from the finish, and the guess to the start
      private final int[] place; // where a corner is in the queue, or -1
      private int[] heap;
      private int size;

      Search(int count) {
        cost = new float[count];
        place = new int[count];
        heap = new int[count];
      }

      float[] run(int from, int[] first, int[] ends, int[] edge, float[] costs) {
        Arrays.fill(cost, Float.POSITIVE_INFINITY);
        Arrays.fill(place, -1);
        size = 0;
        cost[from] = 0;
        up(size++, from);
        while (size > 0) {
          int n = heap[0], last = heap[--size];
          place[n] = -1;
          if (size > 0) down(last);
          for (int i = first[n]; i < first[n + 1]; i++) {
            int to = ends[i];
            float next = cost[n] + costs[edge == null ? i : edge[i]];
            if (next >= cost[to]) continue;
            cost[to] = next;
            up(place[to] >= 0 ? place[to] : size++, to);
          }
        }
        return cost;
      }

      private int[] touched = new int[1 << 14];

      void sweep(Landmarks map, Left left, Costs price) {
        if (real == null) {
          real = new float[cost.length];
          ahead = new float[cost.length];
          Arrays.fill(real, Float.POSITIVE_INFINITY);
          Arrays.fill(cost, Float.POSITIVE_INFINITY);
          Arrays.fill(place, -1);
        }
        int seen = 0;
        size = 0;
        for (int goal : left.goals) {
          if (real[goal] == 0) continue;
          touched[seen++] = goal;
          real[goal] = 0;
          ahead[goal] = (float) left.fromStart(goal);
          cost[goal] = ahead[goal];
          up(size++, goal);
        }
        double time = price.share[0], slope = price.share[1], safety = price.share[2];
        float enough = Float.POSITIVE_INFINITY;
        while (size > 0 && cost[heap[0]] <= enough) {
          int n = heap[0], last = heap[--size];
          place[n] = -1;
          if (size > 0) down(last);
          left.add(map.all[n], real[n]);
          if (enough == Float.POSITIVE_INFINITY) for (int start : left.starts) if (start == n) enough = cost[n];
          boolean finish = real[n] == 0;
          for (int i = map.first[n]; i < map.first[n + 1]; i++) {
            int light = map.lights[i];
            double street = map.ride[i * KINDS] * time + map.ride[i * KINDS + 1] * slope + map.ride[i * KINDS + 2] * safety + ((light & 1) != 0 ? price.light : 0);
            if (map.ride[i * KINDS] == Float.POSITIVE_INFINITY) street = Double.POSITIVE_INFINITY;
            double onFoot = map.push[i] * price.pushing + ((light & 2) != 0 ? price.lightOnFoot : 0);
            if (!finish) {
              street += Math.min(map.turn[i] * price.each, price.getOff);
              onFoot += Math.min(map.turnOnFoot[i] * price.pushing, price.getOff);
            }
            float next = (float) (real[n] + Math.min(street, onFoot));
            int to = map.ends[i];
            if (next >= real[to]) continue;
            if (real[to] == Float.POSITIVE_INFINITY) {
              if (seen == touched.length) touched = Arrays.copyOf(touched, seen * 2);
              touched[seen++] = to;
              ahead[to] = (float) left.fromStart(to);
            }
            real[to] = next;
            cost[to] = next + ahead[to];
            up(place[to] >= 0 ? place[to] : size++, to);
          }
        }
        left.done = enough == Float.POSITIVE_INFINITY ? 0 : enough;
        while (size > 0) place[heap[--size]] = -1;
        for (int i = 0; i < seen; i++) real[touched[i]] = cost[touched[i]] = Float.POSITIVE_INFINITY;
      }

      private void up(int i, int n) {
        while (i > 0) {
          int above = (i - 1) >> 1;
          if (cost[heap[above]] <= cost[n]) break;
          heap[i] = heap[above];
          place[heap[i]] = i;
          i = above;
        }
        heap[i] = n;
        place[n] = i;
      }

      private void down(int n) {
        int i = 0;
        for (int below; (below = 2 * i + 1) < size; i = below) {
          if (below + 1 < size && cost[heap[below + 1]] < cost[heap[below]]) below++;
          if (cost[heap[below]] >= cost[n]) break;
          heap[i] = heap[below];
          place[heap[i]] = i;
        }
        heap[i] = n;
        place[n] = i;
      }
    }
  }
}
