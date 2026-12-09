import type { NativeWork } from "./drivers/fixtureStorage";
/** Public list-price arithmetic; observed capacity is diagnostic-only and excludes public RPC IO. */
export function estimateCost(work: NativeWork, http: number, invokes: number) {
  const rates = {
    readPerMillion: 0.125,
    writePerMillion: 0.625,
    lambdaPerMillion: 0.2,
    lambdaGBSecond: 0.0000166667,
    restPerMillion: 3.5,
  };
  return {
    region: "us-east-1",
    rateDate: "2026-12-09",
    rates,
    returnedPrivateCapacityUSD: work.capacityResponses
      ? (work.readCapacity * rates.readPerMillion +
          work.writeCapacity * rates.writePerMillion) /
        1e6
      : null,
    privateCommandIllustrationUSD:
      (work.reads * rates.readPerMillion +
        work.writes * rates.writePerMillion) /
      1e6,
    requestIllustrationUSD:
      ((http + invokes) * rates.lambdaPerMillion +
        http * rates.restPerMillion) /
      1e6,
    lambdaComputeIllustrationUSD: {
      aggregate300Seconds512MB: 300 * 0.5 * rates.lambdaGBSecond,
      aggregate600Seconds512MB: 600 * 0.5 * rates.lambdaGBSecond,
    },
    planningEnvelopeUSD: [0.02, 0.1],
    caveats:
      "Before credits; command counts are not capacity. HTTP counts conservatively include static readiness. No billed duration measured. Public RPC capacity, failed/unknown work, S3/logs/retained tombstones/storage are unpriced; envelope is provisional, not a cap or guarantee. Offline capacity is unavailable, not zero cost.",
  };
}
