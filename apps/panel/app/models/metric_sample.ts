import { MetricSampleSchema } from '#database/schema'

export default class MetricSample extends MetricSampleSchema {
  static table = 'metric_samples'
}
