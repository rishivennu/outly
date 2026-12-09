/** R1422: CSV import for the bulk planner. The parser, the row mapper (plain-words errors), timezones and DST, matching. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { bookingGroups, bookingOutcome, bookingSummary, claimFiles, csvTemplate, decodeCsv, firstTooSoon, importCsv, matchRows, parseCsv, readClock, readPlatforms, readWhen, sameFile, sniffDelimiter, splitMatches, toCsv, type CsvContext } from "../lib/posts/csv";
import { BULK_MAX } from "../lib/posts/bulk";

const NOW = Date.parse("2026-12-09T06:00:00Z");
const ctx = (over: Partial<CsvContext> = {}): CsvContext => ({ tz: "Asia/Kolkata", now: NOW, connected: ["instagram", "youtube", "x", "threads"], defaults: ["instagram"], noX: null, ...over });
const cells = (t: string) => parseCsv(t).records.map((r) => r.cells);
const one = (row: string, c = ctx(), head = "file,title,caption,date,time,platforms") => importCsv(`${head}\n${row}\n`, c).rows[0]!;

describe("parseCsv (RFC 4180)", () => {
  test("plain fields, LF and CRLF, with or without a final line break", () => {
    expect(cells("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(cells("a,b\r\n1,2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
    expect(cells("a,b\r\n1,2\n3,4\r\n")).toEqual([["a", "b"], ["1", "2"], ["3", "4"]]);
  });
  test("quoted commas, line breaks and doubled quotes", () => {
    expect(cells('a,"b, c","say ""hi""","x\r\ny\nz"\n')).toEqual([["a", "b, c", 'say "hi"', "x\r\ny\nz"]]);
    expect(cells('""\n')).toEqual([[""]]);
    expect(cells('"",""')).toEqual([["", ""]]);
  });
  test("a UTF-8 BOM is dropped, the rest of the text is kept as is", () => {
    expect(cells("\uFEFFfile,caption\nv.mp4,नमस्ते 🎬")).toEqual([["file", "caption"], ["v.mp4", "नमस्ते 🎬"]]);
  });
  test("empty fields and blank lines", () => {
    expect(cells("a,,c\n,,\n\n")).toEqual([["a", "", "c"], ["", "", ""]]);
  });
  test("line numbers count the breaks inside quoted cells", () => {
    expect(parseCsv('h\n"one\ntwo"\nthree\n').records.map((r) => r.line)).toEqual([1, 2, 4]);
  });
  test("a quote that never closes is an error naming its line", () => {
    const p = parseCsv('file,caption\nv.mp4,"open\nstill open');
    expect(p.records).toEqual([]);
    expect(p.error).toBe("A quote that opens on line 2 is never closed. Check that line in the file.");
  });
  test("a quote inside an unquoted field is kept as a character", () => {
    expect(cells('5" screen,b')).toEqual([['5" screen', "b"]]);
  });
  test("toCsv round-trips through parseCsv", () => {
    const rows = [["file", "caption"], ["a,b.mp4", 'He said "go"\nthen left'], ["plain", ""]];
    const out = toCsv(rows);
    expect(out.startsWith("\uFEFF")).toBe(true);
    expect(cells(out)).toEqual(rows);
  });
});

describe("importCsv headers and the whole file", () => {
  test("header names ignore case, spaces and a few common aliases", () => {
    const r = importCsv("File Name,TITLE,Caption,Date,Time,Platform\nv.mp4,Hi,Cap,2026-12-10,18:30,YouTube\n", ctx());
    expect(r.error).toBeNull();
    expect(r.rows[0]).toMatchObject({ file: "v.mp4", title: "Hi", caption: "Cap", platforms: ["youtube"], errors: [] });
  });
  test("no file column, an empty file, a header with no rows, a column twice", () => {
    expect(importCsv("caption,date\nx,2026-12-10\n", ctx()).error).toContain("needs a column called file");
    expect(importCsv("vid\u00e9o;l\u00e9gende\nx;y\n", ctx()).error).toContain("save it as CSV UTF-8");
    expect(importCsv("", ctx()).error).toContain("That file is empty.");
    expect(importCsv("file,caption\n\n", ctx()).error).toBe("There are no videos in that file, only the header line.");
    expect(importCsv("file,File\na,b\n", ctx()).error).toBe("The file has two file columns. Keep one and import it again.");
  });
  test("a first_comment column is said to be unused, and so are unknown columns", () => {
    const r = importCsv("file,first_comment,notes,owner\nv.mp4,hello,x,y\n", ctx());
    expect(r.notes[0]).toContain("First comments aren't part of a batch yet");
    expect(r.notes[1]).toBe("These columns aren't used: notes and owner.");
  });
  test(`rows are capped at BULK_MAX (${BULK_MAX}) with a note`, () => {
    const body = Array.from({ length: BULK_MAX + 4 }, (_, i) => `v${i}.mp4`).join("\n");
    const r = importCsv(`file\n${body}\n`, ctx());
    expect(r.rows).toHaveLength(BULK_MAX);
    expect(r.notes).toContain(`The file has ${BULK_MAX + 4} rows and a batch holds up to ${BULK_MAX}, so only the first ${BULK_MAX} are in. Import the rest as another batch.`);
  });
  test("each row keeps the line it came from, past multi-line captions", () => {
    const r = importCsv('file,caption\na.mp4,"two\nlines"\nb.mp4,one\n', ctx());
    expect(r.rows.map((x) => x.line)).toEqual([2, 4]);
    expect(r.rows[0]!.caption).toBe("two\nlines");
  });
});

describe("importCsv rows", () => {
  test("a good row: title from the file name when empty, no time = suggested", () => {
    const r = one("my_trip-day 2.mp4,,Cap,,,");
    expect(r).toEqual({ line: 2, file: "my_trip-day 2.mp4", title: "My trip day 2", caption: "Cap", hashtags: "", at: null, platforms: null, errors: [] });
  });
  test("missing file name, a photo, the same file twice", () => {
    expect(one(",T,C,,,").errors).toEqual(["No file name. Put the video's file name in the file column."]);
    expect(one("cover.JPG,,,,,").errors).toEqual(["cover.JPG is a photo. A batch is videos; post photos from Create."]);
    const r = importCsv("file\nA.mp4\na.MP4\n", ctx()).rows;
    expect(r[0]!.errors).toEqual([]);
    expect(r[1]!.errors).toEqual(["Line 2 has the same file. Each video goes in a batch once."]);
  });
  test("platforms: names, aliases, separators; unknown, not connected, X on a plan without X", () => {
    expect(readPlatforms("Instagram; yt | twitter,threads instagram")).toEqual({ platforms: ["instagram", "youtube", "x", "threads"], unknown: [] });
    expect(one("v.mp4,,,,,instagram;myspace").errors).toEqual(['"myspace" isn\'t a place Outlly posts to. Use one of: instagram, youtube, x, tiktok, threads, facebook, linkedin.']);
    expect(one("v.mp4,,,,,tiktok").errors).toEqual(["TikTok isn't connected. Connect it in Accounts, or take it off this row."]);
    expect(one("v.mp4,,,,,x", ctx({ noX: "Free" })).errors).toEqual(["Posting to X isn't part of Free. Upgrade to post to X, or take X off this row."]);
    expect(one("v.mp4,,,,,x").platforms).toEqual(["x"]);
  });
  test("a caption too long for a platform, the row's own or the planner's", () => {
    const long = "a".repeat(600);
    expect(one(`v.mp4,,${long},,,instagram;x;threads`).errors).toEqual(["The caption is 600 characters. X allows 280 and Threads allows 500."]);
    expect(one(`v.mp4,,${long},,,`, ctx({ defaults: ["x"] })).errors).toEqual(["The caption is 600 characters. X allows 280."]);
    expect(one(`v.mp4,,${long},,,instagram`).errors).toEqual([]);
  });
  test("a title too long for YouTube, or over 200 anywhere", () => {
    expect(one(`v.mp4,${"t".repeat(140)},,,,youtube`).errors).toEqual(["The title is 140 characters. YouTube allows 100."]);
    expect(one(`v.mp4,${"t".repeat(201)},,,,instagram`).errors).toEqual(["The title is 201 characters. Keep it to 200."]);
  });
  test("hashtags over 1,000 characters", () => {
    expect(one(`v.mp4,${"#a".repeat(501)}`, ctx(), "file,hashtags").errors).toEqual(["The hashtags are 1,002 characters. Keep them to 1,000."]);
  });
  test("date and time: half given, unreadable, not a real date, passed", () => {
    expect(one("v.mp4,,,2026-12-10,,").errors[0]).toContain("Add a time, like 18:30 or 6:30 PM");
    expect(one("v.mp4,,,,18:30,").errors[0]).toContain("Add a date as YYYY-MM-DD");
    expect(one("v.mp4,,,10/12/2026,18:30,").errors).toEqual(['"10/12/2026" isn\'t a date we can read. Write it as YYYY-MM-DD, like 2027-01-31: a date like 01/02/2027 can mean two different days.']);
    expect(one("v.mp4,,,2026-12-10,6.30,").errors).toEqual(['"6.30" isn\'t a time we can read. Use HH:MM on a 24-hour clock, like 18:30, or add AM or PM, like 6:30 PM.']);
    expect(one("v.mp4,,,2026-12-10,24:00,").errors[0]).toContain("isn't a time we can read");
    expect(one("v.mp4,,,2027-02-29,10:00,").errors).toEqual(["2027-02-29 isn't a real date."]);
    // NOW is 11:30 in Kolkata on 9 Dec
    expect(one("v.mp4,,,2026-12-09,11:00,").errors).toEqual(["2026-12-09 11:00 has already passed. Pick a time at least a minute from now."]);
    expect(one("v.mp4,,,2026-12-09,11:30,").errors[0]).toContain("has already passed");
    expect(one("v.mp4,,,2026-12-09,11:32,").errors).toEqual([]);
  });
  test("several problems on one row are all listed", () => {
    expect(one(",,,2026-13-01,9:00,tiktok").errors).toHaveLength(3);
  });
});

describe("times are in the person's timezone, DST-correct", () => {
  test("Kolkata has no DST", () => {
    expect(readWhen("2026-12-10", "18:30", "Asia/Kolkata").at!.toISOString()).toBe("2026-12-10T13:00:00.000Z");
    expect(one("v.mp4,,,2026-12-10,18:30,").at).toBe("2026-12-10T13:00:00.000Z");
  });
  test("New York: EST in winter, EDT in summer, seconds and single-digit hours read", () => {
    expect(readWhen("2027-01-15", "9:00", "America/New_York").at!.toISOString()).toBe("2027-01-15T14:00:00.000Z");
    expect(readWhen("2027-03-15", "09:00:00", "America/New_York").at!.toISOString()).toBe("2027-03-15T13:00:00.000Z");
  });
  test("a time the clocks skip is an error, in New York and London", () => {
    expect(readWhen("2027-03-14", "02:30", "America/New_York").error).toBe("02:30 on 2027-03-14 doesn't happen in America/New_York, because the clocks go forward then. Pick another time.");
    expect(readWhen("2027-03-28", "01:15", "Europe/London").error).toContain("doesn't happen in Europe/London");
    expect(readWhen("2027-03-14", "03:00", "America/New_York").at!.toISOString()).toBe("2027-03-14T07:00:00.000Z");
  });
  test("a time that happens twice when the clocks go back is the first one", () => {
    expect(readWhen("2027-11-07", "01:30", "America/New_York").at!.toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(readWhen("2027-10-31", "01:30", "Europe/London").at!.toISOString()).toBe("2027-10-31T00:30:00.000Z");
  });
  test("the same file in two timezones lands at different instants", () => {
    const row = "v.mp4,,,2027-06-01,09:00,";
    expect(one(row, ctx({ tz: "Asia/Kolkata" })).at).toBe("2027-06-01T03:30:00.000Z");
    expect(one(row, ctx({ tz: "America/Los_Angeles" })).at).toBe("2027-06-01T16:00:00.000Z");
  });
});

describe("matching rows to videos", () => {
  const rows = importCsv("file\nA.mp4\nfrom-library.mov\nnot-here.mp4\nclip\n", ctx()).rows;
  test("file names ignore case, and a name without an extension matches", () => {
    expect(sameFile("A.MP4", "a.mp4")).toBe(true);
    expect(sameFile("clip", "Clip.mov")).toBe(true);
    expect(sameFile("clip.mp4", "clip.mov")).toBe(false);
  });
  test("planner first, then the library, else Add", () => {
    const m = matchRows(rows, [{ key: "r1", name: "a.mp4" }, { key: "r2", name: "CLIP.mp4" }], [{ id: "m1", name: "from-library.mov" }]);
    expect(m.map((x) => x.to)).toEqual([{ kind: "planner", key: "r1" }, { kind: "library", file: { id: "m1", name: "from-library.mov" } }, { kind: "missing" }, { kind: "planner", key: "r2" }]);
  });
  test("'clip' and 'clip.mp4' land on one planner video: the second row says so", () => {
    const twin = importCsv("file\nclip\nclip.mp4\n", ctx()).rows;
    expect(twin[1]!.errors).toEqual([]);
    const m = matchRows(twin, [{ key: "r1", name: "clip.mp4" }], []);
    expect(m.map((x) => x.to.kind)).toEqual(["planner", "missing"]);
    expect(m[1]!.row.errors).toEqual(["Line 2 uses the same video, clip.mp4. Each video goes in a batch once."]);
  });
  test("'clip' and 'clip.mp4' land on one library file: added once, the second row says so", () => {
    const twin = importCsv("file\nclip\nclip.mp4\n", ctx()).rows;
    const m = matchRows(twin, [], [{ id: "m1", name: "clip.mp4" }]);
    expect(m[0]!.to).toEqual({ kind: "library", file: { id: "m1", name: "clip.mp4" } });
    expect(m[1]!.row.errors).toEqual(["Line 2 uses the same video, clip.mp4. Each video goes in a batch once."]);
    expect(splitMatches(m).library).toHaveLength(1);
  });
  test("two library files with the same name are two different videos", () => {
    const rows = importCsv("file\nclip\nclip.mp4\n", ctx()).rows;
    const m = matchRows(rows, [], [{ id: "m1", name: "clip.mp4" }, { id: "m2", name: "clip.mp4" }]);
    expect(m.map((x) => (x.to.kind === "library" ? x.to.file.id : x.to.kind))).toEqual(["m1", "m2"]);
  });
  test("a library file already in the batch isn't added again", () => {
    const rows = importCsv("file\nclip.mp4\nother.mp4\n", ctx()).rows;
    const m = matchRows(rows, [{ key: "r1", name: "clip.mp4", mediaId: "m1" }, { key: "r2", name: "renamed.mp4", mediaId: "m2" }], [{ id: "m2", name: "other.mp4" }]);
    expect(m[0]!.to).toEqual({ kind: "planner", key: "r1" });
    expect(m[1]!.row.errors).toEqual(["other.mp4 is already in this batch. Each video goes in a batch once."]);
  });
  test("two rows waiting for the same file: the second says so", () => {
    const m = matchRows(importCsv("file\nclip\nclip.mov\n", ctx()).rows, [], []);
    expect(m[0]!.row.errors).toEqual([]);
    expect(m[1]!.row.errors).toEqual(["Line 2 uses the same video, clip. Each video goes in a batch once."]);
  });
  test("rows that need a new place stop when the batch is full", () => {
    const planner = Array.from({ length: BULK_MAX - 1 }, (_, i) => ({ key: `k${i}`, name: `p${i}.mp4` }));
    const m = matchRows(rows, planner, []);
    expect(m[0]!.row.errors).toEqual([]);
    expect(m[2]!.row.errors).toEqual([`The batch is full. It holds up to ${BULK_MAX} videos.`]);
  });
  test("a row with errors isn't matched", () => {
    const bad = importCsv("file,platforms\na.mp4,tiktok\n", ctx()).rows;
    expect(matchRows(bad, [{ key: "r1", name: "a.mp4" }], [])[0]!.to).toEqual({ kind: "missing" });
  });
});

describe("the template", () => {
  test("imports cleanly: the right columns, dates ahead in the person's timezone", () => {
    const t = csvTemplate("America/New_York", NOW);
    expect(t.startsWith("\uFEFFfile,title,caption,hashtags,date,time,platforms\r\n")).toBe(true);
    const r = importCsv(t, ctx({ tz: "America/New_York" }));
    expect(r.error).toBeNull();
    expect(r.notes).toEqual([]);
    expect(r.rows.map((x) => x.errors)).toEqual([[], []]);
    expect(r.rows[0]).toMatchObject({ file: "first-video.mp4", platforms: ["instagram", "youtube"], at: "2026-12-10T23:30:00.000Z" });
    expect(r.rows[0]!.caption).toContain('"quotes"');
    expect(r.rows[1]).toMatchObject({ title: "Second video", platforms: null, at: "2026-12-11T14:00:00.000Z" });
  });
});

describe("other separators and encodings", () => {
  test("the separator is read from the header line, quotes respected", () => {
    expect(sniffDelimiter("file;caption;date\n")).toBe(";");
    expect(sniffDelimiter("file\tcaption\n")).toBe("\t");
    expect(sniffDelimiter('"a;b;c",caption\n')).toBe(",");
    expect(sniffDelimiter("file\n")).toBe(",");
  });
  test("a semicolon file (Excel where the decimal mark is a comma) imports", () => {
    const r = importCsv('file;caption;date;time;platforms\nv.mp4;"Hi; there, you";2026-12-10;18:30;instagram,youtube\n', ctx());
    expect(r.error).toBeNull();
    expect(r.rows[0]).toMatchObject({ caption: "Hi; there, you", platforms: ["instagram", "youtube"], at: "2026-12-10T13:00:00.000Z", errors: [] });
  });
  test("a tab file imports", () => {
    const r = importCsv("file\tcaption\ttime\tdate\nv.mp4\tA, b\t9:30 PM\t2026-12-10\n", ctx());
    expect(r.rows[0]).toMatchObject({ caption: "A, b", at: "2026-12-10T16:00:00.000Z", errors: [] });
  });
  const utf16 = (text: string, be: boolean, bom = true) => {
    const out: number[] = bom ? (be ? [0xfe, 0xff] : [0xff, 0xfe]) : [];
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      out.push(...(be ? [c >> 8, c & 255] : [c & 255, c >> 8]));
    }
    return new Uint8Array(out);
  };
  const sheet = "file\tcaption\nv\u00e9lo.mp4\tCaf\u00e9 \u0928\u092e\u0938\u094d\u0924\u0947\n";
  test("UTF-16 LE and BE, with a byte order mark or without, as Excel's Unicode Text saves", () => {
    for (const [be, bom] of [[false, true], [true, true], [false, false], [true, false]] as const) {
      const r = importCsv(decodeCsv(utf16(sheet, be, bom)), ctx());
      expect(r.error).toBeNull();
      expect(r.rows[0]).toMatchObject({ file: "v\u00e9lo.mp4", caption: "Caf\u00e9 \u0928\u092e\u0938\u094d\u0924\u0947" });
    }
  });
  test("UTF-8 with and without a BOM", () => {
    const bytes = new TextEncoder().encode("file,caption\nv.mp4,Caf\u00e9\n");
    expect(importCsv(decodeCsv(bytes), ctx()).rows[0]!.caption).toBe("Caf\u00e9");
    expect(importCsv(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes])), ctx()).rows[0]!.caption).toBe("Caf\u00e9");
  });
  test("bytes that aren't UTF-8 (an older Excel CSV) are said to need CSV UTF-8", () => {
    const latin1 = new Uint8Array([...new TextEncoder().encode("file,caption\nv.mp4,Caf"), 0xe9, 0x0a]);
    const r = importCsv(decodeCsv(latin1), ctx());
    expect(r.rows).toHaveLength(1);
    expect(r.notes.join(" ")).toContain("save it as CSV UTF-8");
  });
});

describe("12-hour times", () => {
  test("AM and PM in the usual spellings", () => {
    expect(readClock("9:30 PM")).toEqual({ h: 21, min: 30 });
    expect(readClock("9:30pm")).toEqual({ h: 21, min: 30 });
    expect(readClock("6 pm")).toEqual({ h: 18, min: 0 });
    expect(readClock("12:15 a.m.")).toEqual({ h: 0, min: 15 });
    expect(readClock("12:00 PM")).toEqual({ h: 12, min: 0 });
    expect(readClock("09:05:00 AM")).toEqual({ h: 9, min: 5 });
  });
  test("impossible 12-hour times are refused", () => {
    for (const t of ["13:00 PM", "0:30 AM", "9:60 PM", "9 P", "noon"]) expect(readClock(t)).toBeNull();
  });
  test("a 12-hour time lands in the person's timezone", () => {
    expect(readWhen("2027-01-15", "9:00 AM", "America/New_York").at!.toISOString()).toBe("2027-01-15T14:00:00.000Z");
  });
});

describe("what the planner does with matches and bookings", () => {
  const rows = importCsv("file,platforms\na.mp4\nlib.mp4\nnew.mp4\nbad.mp4,myspace\n", ctx()).rows;
  test("applying the preview: planner rows, library files, files still to add; bad rows left out", () => {
    const split = splitMatches(matchRows(rows, [{ key: "r1", name: "a.mp4" }], [{ id: "m1", name: "lib.mp4" }]));
    expect([...split.planner.entries()].map(([k, r]) => [k, r.file])).toEqual([["r1", "a.mp4"]]);
    expect(split.library.map((x) => x.file.id)).toEqual(["m1"]);
    expect(split.missing.map((r) => r.file)).toEqual(["new.mp4"]);
  });
  test("added files fill waiting rows by name, one row each", () => {
    const waiting = importCsv("file\nclip\nother.mp4\n", ctx()).rows;
    expect(claimFiles(waiting, ["Clip.mov", "clip.mp4", "x.mp4", "other.mp4"]).map((r) => r?.line ?? null)).toEqual([2, null, null, 3]);
  });
  test("times are judged when booking, not when the file was read", () => {
    const at = "2026-12-09T06:01:30.000Z";
    expect(firstTooSoon([null, at], NOW)).toBe(-1);
    expect(firstTooSoon([null, at], NOW + 60_000)).toBe(1);
    // A row that was fine when the preview opened needs fixing once its time has passed.
    const r = "v.mp4,,,2026-12-09,11:35,";
    expect(one(r, ctx()).errors).toEqual([]);
    expect(one(r, ctx({ now: NOW + 10 * 60_000 })).errors[0]).toContain("has already passed");
  });
  test("videos are grouped by their set of places, in order; no CSV places = one group", () => {
    const vids = [{ p: ["youtube", "instagram"] }, { p: ["x"] }, { p: ["instagram", "youtube"] }] as { p: ("instagram" | "youtube" | "x")[] }[];
    expect(bookingGroups(vids, (v) => v.p)).toEqual([{ platforms: ["instagram", "youtube"], indexes: [0, 2] }, { platforms: ["x"], indexes: [1] }]);
    expect(bookingGroups([1, 2, 3], () => ["instagram"])).toEqual([{ platforms: ["instagram"], indexes: [0, 1, 2] }]);
  });
  test("the bar names each row's own places, not the planner's: one phrase per set of places", () => {
    const name = (p: string) => ({ instagram: "Instagram", youtube: "YouTube", threads: "Threads", x: "X" })[p] ?? p;
    const rows = [{ p: ["threads"] }, { p: ["instagram", "youtube"] }, { p: ["instagram", "youtube"] }] as { p: ("instagram" | "youtube" | "threads")[] }[];
    expect(bookingSummary(bookingGroups(rows, (r) => r.p), name)).toBe("1 post to Threads \u00b7 2 posts to Instagram, YouTube.");
    expect(bookingSummary(bookingGroups([1, 2], () => ["instagram"]), name)).toBe("2 posts to Instagram.");
    expect(bookingSummary(bookingGroups([1], () => []), name)).toBe("1 post to no places picked yet.");
    expect(bookingSummary([], name)).toBe("");
  });
  test("one group refused while the other books: its posts stand, the refused videos are listed with the reason", () => {
    const groups = [{ indexes: [0, 2] }, { indexes: [1] }];
    const out = bookingOutcome(groups, [{ posts: ["p0", "p2"], failed: [{ index: 1, postId: "p2", message: "Saved as a draft." }] }, { error: "Posting to X isn't part of Free." }], (i) => `Video ${i + 1}`);
    expect(out.posts).toEqual(["p0", "p2"]);
    expect(out.failed).toEqual([{ index: 2, postId: "p2", message: "Saved as a draft." }]);
    expect(out.skipped).toEqual([{ title: "Video 2", message: "Posting to X isn't part of Free." }]);
    expect(out.error).toBeNull();
  });
  test("every group refused: nothing booked, the first reason is the error", () => {
    const out = bookingOutcome([{ indexes: [0] }, { indexes: [1] }], [{ error: "First." }, { error: "Second." }], String);
    expect(out).toMatchObject({ posts: [], error: "First." });
  });
});

describe("the planner uses these", () => {
  const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  test("closing the preview puts focus back on Import CSV, not the page body", () => {
    const planner = src("components/create/BulkPlanner.tsx");
    expect(planner).toMatch(/const backToImport = \(\) => requestAnimationFrame\(\(\) => document\.getElementById\("bulk-csv"\)\?\.focus\(\)\);/);
    expect(planner).toMatch(/setSheet\(null\);\r?\n\s*backToImport\(\);/);
    expect(planner).toMatch(/onCancel=\{\(\) => \(setSheet\(null\), backToImport\(\)\)\}/);
  });
  test("a labelled file input, and booking through bookingGroups + bookingOutcome", () => {
    const planner = src("components/create/BulkPlanner.tsx");
    expect(planner).toMatch(/<input\s+id="bulk-csv"\s+type="file"[\s\S]*?<label htmlFor="bulk-csv">/);
    expect(planner).toMatch(/bookingSummary\(bookingGroups\(rows, destOf\), \(p\) => PLATFORM_META\[p\]\.name\)/);
    expect(planner).toMatch(/bookingGroups\(rows, destOf\)[\s\S]*api<Done>\("\/api\/posts\/bulk"[\s\S]*bookingOutcome\(groups, answers/);
  });
});
