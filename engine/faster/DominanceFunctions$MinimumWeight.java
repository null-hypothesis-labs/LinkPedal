// Takes the place of the engine's class of the same name. At every corner the engine keeps the cheapest way to get there and drops the others. It didn't look at
// whether the bike is ridden or pushed, though getting back on costs time, or at which street the way came in by, though the next turn costs time too. So it
// could drop the way that would have been the best in the end. Here a way with a bike is dropped only if another one beats it by more than that could cost.
package org.opentripplanner.street.search.strategy;

import org.opentripplanner.street.model.StreetMode;
import org.opentripplanner.street.search.state.State;

public class DominanceFunctions$MinimumWeight extends DominanceFunctions {

  // More than nearly any turn costs. A wider margin finds hardly anything better.
  private static final double TURN = 15;

  @Override
  public boolean betterOrEqual(State a, State b) {
    double ahead = b.getWeight() - a.getWeight();
    if (ahead < 0) return false;
    if (a.getRequest().mode() != StreetMode.BIKE) return true;
    if (a.isBackWalkingBike() != b.isBackWalkingBike()) return ahead >= a.getRequest().bike().walking().mountDismountCost().toSeconds();
    return a.getBackEdge() == b.getBackEdge() || ahead >= TURN;
  }
}
