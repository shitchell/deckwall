# Sorting rows

One set of sort rules for the `merge` source's `sort` and the `table`/`list` views'
`options.sort`.

- Python: `app/sorting.py` (`sort_rows`, `sorted_indices`, `parse_time`, `sort_errors`)
- JS: `app/ui/js/sorting.js` (`sortRows`, `sortedIndices`, `parseTime`)
- Shared test vectors: `spec/sort-vectors.json`, loaded by `tests/test_sort_vectors.py` and
  `tests/js/sorting.test.mjs`. `{"fn": "sort", "rows", "sort", "order"}` expects
  `order` (source indexes) from `sorted_indices`; `{"fn": "time", "in", "seconds"}`
  expects `parse_time` to return `seconds` (`null` = unparseable).

## Spec

```
sort := key | [key, ...]
key  := {"by": "<dotted key>", "desc"?: false, "as"?: "time"}
```

- **Keys in order.** The first key orders the rows; each later key orders only the rows
  that tie on every key before it.
- **Stable.** Rows that tie on every key keep their source order, under `desc` too.
- **Lookup.** `by` is split on `.` and walked through objects only: a list or a scalar on
  the way, or an absent key, means missing. Only own keys count (in JS, `constructor` is
  not a key of `{}`). A row that is not an object has no keys.
- **Classes, per key**, in this order whatever `desc` says:
  1. numbers (finite; booleans are not numbers);
  2. strings;
  3. everything else, in source order: missing, `null`, booleans, objects, lists,
     non-finite numbers and, with `as: "time"`, values that don't parse.
- **Within a class**, numbers compare numerically and strings by Unicode code point (so
  `"B" < "a"`, `"10" < "9"`, and U+1F600 sorts after U+FF5E). `desc: true` reverses only
  this comparison, never the class order.
- **`as: "time"`** turns each value into an instant (epoch seconds) before comparing, and
  instants count as numbers:
  - a number is epoch seconds;
  - a string must match
    `YYYY-MM-DD(T|t| )hh:mm[:ss[(.|,)fraction]](Z|z|±hh[[:]mm])`: the date and time must
    exist (no Feb 30, hour 24 or second 60), the year is at least 1, the offset is at
    most ±23:59, and the fraction may have any number of digits. The offset is
    required; a time without one is unparseable and is never guessed as UTC;
  - anything else is unparseable.
  Instants equal across offsets (`17:00-05:00` and `22:00Z`) tie.
- **Malformed specs.** `sort_rows`/`sortRows` skip a key that is not an object, whose `by`
  is not a non-empty string, or whose `as` is not `"time"`; `desc` counts only when it is
  `true`. A spec that is neither an object nor a list sorts nothing. Config validation
  (`sort_errors`, used for `merge`) rejects all of these instead.
- **No mutation.** The input list is not touched; the result is a new list holding the
  same row objects. Views use `sorted_indices` so each row keeps its source index.
