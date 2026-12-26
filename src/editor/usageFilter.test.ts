import { expect, it } from "vitest";
import { usageFilter } from "./usageFilter";

async function usagesOfDay(kind: string, text: string) {
  const filter = await usageFilter(kind);
  const places = [...text.matchAll(/\bday\b/g)].map(match => match.index);
  return places.map(place => filter.accepts({ id: "cell" }, text, null, place));
}

it.each([
  ["scala", '%spark\nload(s"a/$day/b", day)', [true, true]],
  ["scala", '%spark\nload(f"${day}%s day")', [true, false]],
  ["scala", '%spark\nsql(s"""\n  select day\n  from t_${lower(day)}\n""")', [false, true]],
  ["scala", '%spark\nload(s"$$day", s"$x.day")', [false, false]],
  ["scala", '%spark\nload("$day") // s"$day"', [false, false]],
  ["python", '%pyspark\nload(f"{day} day")', [true, false]],
])("finds the %s variables in the text of %s", async (kind, text, expected) => {
  expect(await usagesOfDay(kind, text)).toEqual(expected);
});
