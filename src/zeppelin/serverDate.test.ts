import { describe, expect, it } from "vitest";
import { parseZeppelinDate } from "./serverDate";

describe("parseZeppelinDate", () => {
  it("parses the Zeppelin string form", () => {
    const ms = parseZeppelinDate("Dec 3, 2026, 2:32:21 PM");
    expect(ms).not.toBeNull();
    const d = new Date(ms!);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(3);
    expect(d.getHours()).toBe(14);
    expect(d.getMinutes()).toBe(32);
    expect(d.getSeconds()).toBe(21);
  });
  it("handles AM and noon/midnight", () => {
    expect(new Date(parseZeppelinDate("Jan 1, 2026, 12:00:00 AM")!).getHours()).toBe(0);
    expect(new Date(parseZeppelinDate("Jan 1, 2026, 12:00:00 PM")!).getHours()).toBe(12);
  });
  it("gives the same time for the note format and the job format in each time zone", () => {
    const note = parseZeppelinDate("Dec 23, 2026, 2:03:54\u202fPM");
    expect(note).toBe(new Date(2026, 11, 23, 14, 3, 54).getTime());
    for (const zone of ["ICT", "UTC", "GMT+07:00"]) expect(parseZeppelinDate(`Wed Dec 23 14:03:54 ${zone} 2026`)).toBe(note);
  });

  it("gives the clock of the server for the live format and the sidecar format", () => {
    const clock = new Date(2026, 11, 23, 14, 3, 54).getTime();
    for (const zone of ["", "Z", "+0000", "+0900"]) expect(parseZeppelinDate(`2026-12-23T14:03:54${zone}`)).toBe(clock);
  });

  it("returns null for junk", () => {
    expect(parseZeppelinDate("not a date")).toBeNull();
    expect(parseZeppelinDate(null)).toBeNull();
  });
});
