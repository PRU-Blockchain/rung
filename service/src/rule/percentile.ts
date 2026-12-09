// Weighted percentile with plotting position (C_k - w_k / 2) / W, linear interpolation between neighbouring
// points, clamped to the smallest / largest value outside the first / last plotting position.
// Ported line by line from wpct() and pctMixed() in olcu-backtest2.mjs, including the order of summation,
// because the golden fixtures compare to 1e-9.

/**
 * Weighted percentile of values that are already sorted ascending (weights aligned with values).
 * `totalWeight` defaults to the sum of the weights (summed in the given order).
 */
export function weightedPercentileSorted(
  values: ArrayLike<number>,
  weights: ArrayLike<number>,
  q: number,
  totalWeight?: number,
): number {
  const n = values.length;
  if (n === 0) throw new RangeError("weightedPercentileSorted: no values");
  if (weights.length !== n) throw new RangeError("weightedPercentileSorted: values and weights differ in length");
  let W = totalWeight;
  if (W === undefined) {
    W = 0;
    for (let k = 0; k < n; k++) W += weights[k];
  }
  let c = 0;
  let pp = 0;
  let pv = 0;
  for (let k = 0; k < n; k++) {
    c += weights[k];
    const pk = (c - weights[k] / 2) / W;
    if (pk >= q) {
      if (k === 0) return values[0];
      return pv + ((values[k] - pv) * (q - pp)) / (pk - pp);
    }
    pp = pk;
    pv = values[k];
  }
  return values[n - 1];
}

/**
 * Sorts values ascending with their weights. The sort is stable: equal values keep their input order
 * (the reference relies on this, since the order of tied values moves the plotting positions of their neighbours).
 */
export function sortWithWeights(
  values: ArrayLike<number>,
  weights: ArrayLike<number>,
): { values: number[]; weights: number[] } {
  const n = values.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((x, y) => values[x] - values[y]);
  return { values: idx.map((i) => values[i]), weights: idx.map((i) => weights[i]) };
}

/** Weighted percentile of unsorted values (stable sort first, then weightedPercentileSorted). */
export function weightedPercentile(values: ArrayLike<number>, weights: ArrayLike<number>, q: number): number {
  const s = sortWithWeights(values, weights);
  return weightedPercentileSorted(s.values, s.weights, q);
}

/**
 * Weighted percentile of the own analogs (sorted ascending, total weight `ownWeight`) merged with prior points
 * (ascending), each prior point weighing priorWeight / priorPoints.length, total weight ownWeight + priorWeight.
 * On a tie between an own value and a prior point, the own value comes first.
 */
export function mixedWeightedPercentile(
  ownValues: ArrayLike<number>,
  ownWeights: ArrayLike<number>,
  ownWeight: number,
  priorPoints: ArrayLike<number>,
  priorWeight: number,
  q: number,
): number {
  const n = ownValues.length;
  const P = priorPoints.length;
  const pw = priorWeight / P;
  const tv: number[] = [];
  const tw: number[] = [];
  let a = 0;
  let b = 0;
  while (a < n || b < P) {
    if (b >= P || (a < n && ownValues[a] <= priorPoints[b])) {
      tv.push(ownValues[a]);
      tw.push(ownWeights[a]);
      a++;
    } else {
      tv.push(priorPoints[b]);
      tw.push(pw);
      b++;
    }
  }
  return weightedPercentileSorted(tv, tw, q, ownWeight + priorWeight);
}
