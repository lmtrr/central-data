use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::webview::cookie::time::{format_description::well_known::Rfc3339, OffsetDateTime};

const PAGE_ROWS: usize = 100;
const SORT_BATCH: usize = 4096;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    #[default]
    Text,
    Numeric,
    Date,
}

#[derive(Deserialize)]
struct Secondary {
    column: usize,
    mode: Mode,
    descending: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QueryOptions {
    numeric: bool,
    mode: Mode,
    secondary: Option<Secondary>,
    filter_column: Option<usize>,
}

#[derive(Eq, PartialEq, Ord, PartialOrd)]
enum Decimal {
    Negative(Reverse<(i64, String)>),
    Zero,
    Positive(i64, String),
}

impl Decimal {
    fn parse(value: &str) -> Option<Self> {
        let (mantissa, exponent) = match value.trim().split_once(['e', 'E']) {
            Some((base, power)) => (base, power.parse::<i64>().ok()?),
            None => (value.trim(), 0),
        };
        let magnitude = mantissa.strip_prefix(['-', '+']).unwrap_or(mantissa);
        let (whole, fraction) = magnitude.split_once('.').unwrap_or((magnitude, ""));
        let digits = [whole, fraction].concat();
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let significant = digits.trim_start_matches('0');
        if significant.is_empty() {
            return Some(Self::Zero);
        }
        // Compare the decimal point position first, then the significant digits.
        let position = exponent.checked_add(significant.len() as i64 - fraction.len() as i64)?;
        let digits = significant.trim_end_matches('0').to_owned();
        Some(if mantissa.starts_with('-') {
            Self::Negative(Reverse((position, digits)))
        } else {
            Self::Positive(position, digits)
        })
    }
}

fn timestamp(value: &str) -> Option<i128> {
    let value = value.trim();
    let normalized = match value.get(10..)? {
        "" => format!("{value}T00:00:00Z"),
        tail if !tail.starts_with(['T', 't', ' ']) => return None,
        tail if !tail.contains(['Z', 'z', '+', '-']) => format!("{value}Z"),
        _ => value.to_owned(),
    };
    OffsetDateTime::parse(&normalized, &Rfc3339)
        .ok()
        .map(|time| time.unix_timestamp_nanos())
}

#[derive(Eq, PartialEq, Ord, PartialOrd)]
enum Key {
    Text(String),
    Number(Decimal),
    Date(i128),
}

#[derive(Eq, PartialEq, Ord, PartialOrd)]
enum SortKey {
    Ascending(Key),
    Descending(Reverse<Key>),
    Invalid,
}

impl SortKey {
    fn new(value: &str, mode: Mode, descending: bool) -> Self {
        let key = match mode {
            Mode::Text => Some(Key::Text(value.to_lowercase())),
            Mode::Numeric => Decimal::parse(value).map(Key::Number),
            Mode::Date => timestamp(value).map(Key::Date),
        };
        match key {
            None => Self::Invalid,
            Some(k) if descending => Self::Descending(Reverse(k)),
            Some(k) => Self::Ascending(k),
        }
    }
}

fn check_open(closed: &AtomicBool) -> io::Result<()> {
    if closed.load(Ordering::Relaxed) {
        return Err(io::Error::other("Result closed"));
    }
    Ok(())
}

fn sort_offsets<K: Ord>(
    rows: &mut [(K, u64)],
    mut check: impl FnMut() -> io::Result<()>,
) -> io::Result<Vec<u64>> {
    // Sort bounded runs so close can stop both the sort and the merge.
    for run in rows.chunks_mut(SORT_BATCH) {
        check()?;
        run.sort_unstable();
    }
    let mut offsets = Vec::with_capacity(rows.len());
    let mut heads = BinaryHeap::new();
    for i in (0..rows.len()).step_by(SORT_BATCH) {
        heads.push(Reverse((&rows[i], i)));
    }
    while let Some(Reverse(((_, offset), i))) = heads.pop() {
        if offsets.len() % SORT_BATCH == 0 {
            check()?;
        }
        offsets.push(*offset);
        let next = i + 1;
        if next < rows.len() && next % SORT_BATCH != 0 {
            heads.push(Reverse((&rows[next], next)));
        }
    }
    Ok(offsets)
}

struct Snapshot {
    file: File,
    boundaries: Vec<u64>,
    total: usize,
    order: Option<Vec<u64>>,
}

impl Snapshot {
    fn create(data: &str) -> io::Result<Self> {
        let mut file = tempfile::tempfile()?;
        file.write_all(data.as_bytes())?;
        let mut boundaries = vec![0];
        let mut total = usize::from(!data.is_empty() && !data.ends_with('\n'));
        for (i, (offset, _)) in data.match_indices('\n').enumerate() {
            total += 1;
            if (i + 1) % PAGE_ROWS == 0 {
                boundaries.push(offset as u64 + 1);
            }
        }
        if boundaries.last() != Some(&(data.len() as u64)) {
            boundaries.push(data.len() as u64);
        }
        Ok(Self {
            file,
            boundaries,
            total,
            order: None,
        })
    }

    fn query(
        &mut self,
        filter: &str,
        column: Option<usize>,
        descending: bool,
        options: Option<QueryOptions>,
        closed: &AtomicBool,
    ) -> io::Result<Value> {
        let counts = options.is_some();
        let options = options.unwrap_or_default();
        let mode = if options.numeric {
            Mode::Numeric
        } else {
            options.mode
        };
        let needle = filter.trim().to_lowercase();
        if needle.is_empty() && column.is_none() {
            self.order = None;
            return Ok(self.response(counts));
        }
        self.file.rewind()?;
        let mut reader = BufReader::new(&self.file);
        let mut offset = 0;
        let mut rows = Vec::new();
        let mut offsets = Vec::new();
        let mut line = String::new();
        loop {
            check_open(closed)?;
            line.clear();
            let size = reader.read_line(&mut line)?;
            if size == 0 {
                break;
            }
            let text = line.trim_end_matches(['\n', '\r']);
            let field = |c| text.split('\t').nth(c).unwrap_or_default();
            if needle.is_empty()
                || options
                    .filter_column
                    .map_or(text, field)
                    .to_lowercase()
                    .contains(&needle)
            {
                if let Some(c) = column {
                    let key = SortKey::new(field(c), mode, descending);
                    let secondary = options
                        .secondary
                        .as_ref()
                        .map(|s| Box::new(SortKey::new(field(s.column), s.mode, s.descending)));
                    rows.push(((key, secondary), offset));
                } else {
                    offsets.push(offset);
                }
            }
            offset += size as u64;
        }
        if column.is_some() {
            offsets = sort_offsets(&mut rows, || check_open(closed))?;
        }
        check_open(closed)?;
        self.order = Some(offsets);
        Ok(self.response(counts))
    }

    fn matches(&self) -> usize {
        self.order.as_ref().map_or(self.total, Vec::len)
    }

    fn response(&self, counts: bool) -> Value {
        let matches = self.matches();
        let pages = matches.div_ceil(PAGE_ROWS);
        if !counts {
            return Value::from(pages);
        }
        serde_json::json!({"pages": pages, "matches": matches})
    }

    fn export(
        &mut self,
        headers: &[String],
        file: &mut File,
        closed: &AtomicBool,
    ) -> io::Result<()> {
        let mut writer = io::BufWriter::new(file);
        csv_row(&mut writer, headers.iter().map(String::as_str))?;
        for page in 0..self.matches().div_ceil(PAGE_ROWS) {
            check_open(closed)?;
            for line in self.read(page)?.lines() {
                csv_row(&mut writer, line.split('\t'))?;
            }
        }
        writer.flush()?;
        check_open(closed)
    }

    fn read(&mut self, page: usize) -> io::Result<String> {
        if let Some(order) = &self.order {
            let offsets = order
                .chunks(PAGE_ROWS)
                .nth(page)
                .ok_or_else(|| io::Error::other("Invalid result page"))?;
            let mut reader = BufReader::new(&self.file);
            let mut text = String::new();
            for offset in offsets {
                reader.seek(SeekFrom::Start(*offset))?;
                reader.read_line(&mut text)?;
                if !text.ends_with('\n') {
                    text.push('\n');
                }
            }
            return Ok(text);
        }
        if page >= self.boundaries.len() - 1 {
            return Err(io::Error::other("Invalid result page"));
        }
        let start = self.boundaries[page];
        self.file.seek(SeekFrom::Start(start))?;
        let mut result = String::new();
        (&self.file)
            .take(self.boundaries[page + 1] - start)
            .read_to_string(&mut result)?;
        Ok(result)
    }
}

fn csv_row<'a>(writer: &mut impl Write, fields: impl Iterator<Item = &'a str>) -> io::Result<()> {
    for (i, field) in fields.enumerate() {
        if i != 0 {
            writer.write_all(b",")?;
        }
        let trimmed = field.trim_start();
        let formula = field.starts_with(['\r', '\n', '\t'])
            || trimmed.starts_with(['=', '+', '@'])
            || (trimmed.starts_with('-') && Decimal::parse(trimmed).is_none());
        writer.write_all(b"\"")?;
        if formula {
            writer.write_all(b"'")?;
        }
        writer.write_all(field.replace('"', "\"\"").as_bytes())?;
        writer.write_all(b"\"")?;
    }
    writer.write_all(b"\r\n")
}

struct Handle {
    snapshot: Mutex<Snapshot>,
    closed: AtomicBool,
}

impl Handle {
    fn new(snapshot: Snapshot) -> Arc<Self> {
        Arc::new(Self {
            snapshot: Mutex::new(snapshot),
            closed: AtomicBool::new(false),
        })
    }
}

#[derive(Default)]
pub struct Pages {
    next: AtomicU32,
    snapshots: Mutex<HashMap<u32, Arc<Handle>>>,
}

impl Pages {
    fn get(&self, id: u32) -> Result<Arc<Handle>, String> {
        self.snapshots
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(|| "Result closed".into())
    }

    fn close(&self, id: u32) {
        if let Some(handle) = self.snapshots.lock().unwrap().remove(&id) {
            handle.closed.store(true, Ordering::Relaxed);
        }
    }
}

#[derive(Serialize)]
pub struct Table {
    id: u32,
    cell: usize,
    headers: Vec<String>,
    pages: usize,
    total: usize,
}

fn tables(note: Value) -> io::Result<Vec<(Table, Snapshot)>> {
    let mut results = Vec::new();
    for (index, cell) in note["paragraphs"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        for msg in cell["results"]["msg"].as_array().into_iter().flatten() {
            if msg["type"] != "TABLE" {
                continue;
            }
            let Some((header, rows)) = msg["data"].as_str().and_then(|s| s.split_once('\n')) else {
                continue;
            };
            if rows.is_empty() {
                continue;
            }
            let snapshot = Snapshot::create(rows)?;
            results.push((
                Table {
                    id: 0,
                    cell: index + 1,
                    headers: header
                        .trim_end_matches('\r')
                        .split('\t')
                        .map(String::from)
                        .collect(),
                    pages: snapshot.boundaries.len() - 1,
                    total: snapshot.total,
                },
                snapshot,
            ));
        }
    }
    Ok(results)
}

fn source_lines(mut note: Value) -> Vec<String> {
    note["paragraphs"]
        .as_array_mut()
        .into_iter()
        .flatten()
        .map(|cell| match cell.get_mut("text").map(Value::take) {
            Some(Value::String(text)) => text,
            _ => String::new(),
        })
        .collect()
}

#[tauri::command]
pub async fn notebook_sources(
    client: tauri::State<'_, crate::backend::SidecarState>,
    params: Value,
    connection_id: String,
) -> Result<Vec<String>, String> {
    let note =
        crate::backend::call_sidecar(&client, "zeppelin.note.get", params, Some(&connection_id)).await?;
    Ok(source_lines(note))
}

#[tauri::command]
pub async fn inspect_tables(
    state: tauri::State<'_, Pages>,
    client: tauri::State<'_, crate::backend::SidecarState>,
    params: Value,
    connection_id: String,
) -> Result<Vec<Table>, String> {
    let note =
        crate::backend::call_sidecar(&client, "zeppelin.note.get", params, Some(&connection_id)).await?;
    let results = tokio::task::spawn_blocking(move || tables(note))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let mut snapshots = state.snapshots.lock().unwrap();
    Ok(results
        .into_iter()
        .map(|(mut table, snapshot)| {
            table.id = state.next.fetch_add(1, Ordering::Relaxed);
            snapshots.insert(table.id, Handle::new(snapshot));
            table
        })
        .collect())
}

#[tauri::command]
pub async fn snapshot_result(
    state: tauri::State<'_, Pages>,
    data: String,
) -> Result<(u32, usize), String> {
    let snapshot = tokio::task::spawn_blocking(move || Snapshot::create(&data))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let pages = snapshot.boundaries.len() - 1;
    let id = state.next.fetch_add(1, Ordering::Relaxed);
    state
        .snapshots
        .lock()
        .unwrap()
        .insert(id, Handle::new(snapshot));
    Ok((id, pages))
}

#[tauri::command]
pub async fn result_page(
    state: tauri::State<'_, Pages>,
    id: u32,
    page: usize,
) -> Result<String, String> {
    let handle = state.get(id)?;
    tokio::task::spawn_blocking(move || handle.snapshot.lock().unwrap().read(page))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn query_result(
    state: tauri::State<'_, Pages>,
    id: u32,
    filter: String,
    column: Option<usize>,
    descending: bool,
    options: Option<QueryOptions>,
) -> Result<Value, String> {
    let handle = state.get(id)?;
    tokio::task::spawn_blocking(move || {
        handle
            .snapshot
            .lock()
            .unwrap()
            .query(&filter, column, descending, options, &handle.closed)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_saved_csv(
    app: tauri::AppHandle,
    state: tauri::State<'_, Pages>,
    id: u32,
    headers: Vec<String>,
) -> Result<bool, String> {
    let handle = state.get(id)?;
    let Some(path) = super::result_files::destination(&app).await? else {
        return Ok(false);
    };
    tokio::task::spawn_blocking(move || {
        let mut snapshot = handle.snapshot.lock().unwrap();
        crate::result_files::write_export(&path, |file| {
            snapshot.export(&headers, file, &handle.closed)
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn close_result(state: tauri::State<'_, Pages>, id: u32) {
    state.close(id);
}

#[cfg(test)]
mod tests {
    use super::*;
    static OPEN: AtomicBool = AtomicBool::new(false);

    #[test]
    fn numeric_order_keeps_large_integers_distinct() {
        let mut snapshot =
            Snapshot::create("9007199254740993\n10\n 2 \n-1e3\n9007199254740992").unwrap();
        snapshot
            .query(
                "",
                Some(0),
                false,
                Some(QueryOptions {
                    numeric: true,
                    ..Default::default()
                }),
                &OPEN,
            )
            .unwrap();
        assert_eq!(
            snapshot.read(0).unwrap(),
            "-1e3\n 2 \n10\n9007199254740992\n9007199254740993\n"
        );
    }

    #[test]
    fn decimals_preserve_precision_sign_and_equal_values() {
        let mut snapshot = Snapshot::create(
            "1e400\n10\n9.75\n.10000000000000000001\n+.1\n0.10\n-0\n-1e-400\n-2.03\n-2.0301",
        )
        .unwrap();
        let options = serde_json::from_value(serde_json::json!({"mode":"numeric"})).unwrap();
        snapshot
            .query("", Some(0), false, Some(options), &OPEN)
            .unwrap();
        assert_eq!(
            snapshot.read(0).unwrap(),
            "-2.0301\n-2.03\n-1e-400\n-0\n+.1\n0.10\n.10000000000000000001\n9.75\n10\n1e400\n"
        );
    }

    #[test]
    fn orders_dates_and_timestamps_by_instant_with_invalid_dates_last() {
        let mut snapshot = Snapshot::create("2025-02-29\n2024-02-29T02:00:00+03:00\n2024-02-29\n2024-02-29 00:00:00.000000001\n2024-02-29T00:00:00Z").unwrap();
        let options = serde_json::from_value(serde_json::json!({"mode":"date"})).unwrap();
        snapshot
            .query("", Some(0), true, Some(options), &OPEN)
            .unwrap();
        assert_eq!(snapshot.read(0).unwrap(), "2024-02-29 00:00:00.000000001\n2024-02-29\n2024-02-29T00:00:00Z\n2024-02-29T02:00:00+03:00\n2025-02-29\n");
    }

    #[test]
    fn secondary_sort_breaks_ties_across_runs_in_its_own_direction() {
        let mut snapshot =
            Snapshot::create(&("b\t2\n".repeat(SORT_BATCH) + "B\t10\na\t1\nb\t02")).unwrap();
        let options = serde_json::from_value(serde_json::json!({
            "secondary":{"column":1,"mode":"numeric","descending":true}
        }))
        .unwrap();
        snapshot
            .query("", Some(0), false, Some(options), &OPEN)
            .unwrap();
        assert!(snapshot.read(0).unwrap().starts_with("a\t1\nB\t10\nb\t2\n"));
        assert!(snapshot
            .read(SORT_BATCH / PAGE_ROWS)
            .unwrap()
            .ends_with("b\t02\n"));
    }

    #[test]
    fn cancellation_interrupts_sort_runs_and_merge() {
        for cancel_at in [2, 4] {
            let mut rows = vec![(0, 0); SORT_BATCH + 1];
            let mut checks = 0;
            let result = sort_offsets(&mut rows, || {
                checks += 1;
                check_open(&AtomicBool::new(checks == cancel_at))
            });
            assert_eq!(result.unwrap_err().to_string(), "Result closed");
            assert_eq!(checks, cancel_at);
        }
    }

    #[test]
    fn export_writes_all_matching_pages_in_applied_order_and_escapes_cells() {
        let mut snapshot =
            Snapshot::create(&("yes\t-2\r\n".repeat(PAGE_ROWS) + "no\t0\nyes\t=1,\"x\"")).unwrap();
        snapshot.query("yes", Some(1), true, None, &OPEN).unwrap();
        let mut file = tempfile::tempfile().unwrap();
        snapshot
            .export(&["id".into(), "@value".into()], &mut file, &OPEN)
            .unwrap();
        file.rewind().unwrap();
        let mut csv = String::new();
        file.read_to_string(&mut csv).unwrap();
        assert_eq!(
            csv,
            "\"id\",\"'@value\"\r\n\"yes\",\"'=1,\"\"x\"\"\"\r\n".to_owned()
                + &"\"yes\",\"-2\"\r\n".repeat(PAGE_ROWS)
        );
    }

    #[test]
    fn closed_export_preserves_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("result.csv");
        std::fs::write(&path, "old").unwrap();
        let mut snapshot = Snapshot::create("row").unwrap();
        let result = crate::result_files::write_export(&path, |file| {
            snapshot.export(&["id".into()], file, &AtomicBool::new(true))
        });
        assert!(result.is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "old");
    }

    #[test]
    fn invalid_numbers_stay_last_in_input_order() {
        let mut snapshot = Snapshot::create("a\tNaN\nb\t2\nc\t\nd\ne\tinf\nf\tbad\ng\t10").unwrap();
        for descending in [true, false] {
            snapshot
                .query(
                    "",
                    Some(1),
                    descending,
                    Some(QueryOptions {
                        numeric: true,
                        ..Default::default()
                    }),
                    &OPEN,
                )
                .unwrap();
            let valid = if descending {
                "g\t10\nb\t2"
            } else {
                "b\t2\ng\t10"
            };
            assert_eq!(
                snapshot.read(0).unwrap(),
                format!("{valid}\na\tNaN\nc\t\nd\ne\tinf\nf\tbad\n")
            );
        }
    }

    #[test]
    fn filters_only_the_selected_column_and_counts_all_matches() {
        let mut snapshot =
            Snapshot::create(&("yes\tno\nyes\n".repeat(PAGE_ROWS) + "no\tYES\n")).unwrap();
        let options = serde_json::from_value(serde_json::json!({"filterColumn":1})).unwrap();
        assert_eq!(
            snapshot
                .query("yes", None, false, Some(options), &OPEN)
                .unwrap(),
            serde_json::json!({"pages":1,"matches":1})
        );
        assert_eq!(snapshot.read(0).unwrap(), "no\tYES\n");
        assert_eq!(
            snapshot
                .query("", None, false, Some(QueryOptions::default()), &OPEN)
                .unwrap(),
            serde_json::json!({"pages":3,"matches":201})
        );
    }

    #[test]
    fn close_stops_scans_without_waiting_for_the_snapshot_lock() {
        let pages = Pages::default();
        pages
            .snapshots
            .lock()
            .unwrap()
            .insert(1, Handle::new(Snapshot::create("row").unwrap()));
        let handle = pages.get(1).unwrap();
        let mut snapshot = handle.snapshot.lock().unwrap();
        pages.close(1);
        assert!(pages.get(1).is_err());
        assert!(snapshot
            .query("row", None, false, None, &handle.closed)
            .is_err());
    }

    #[test]
    #[ignore = "Run with --ignored --nocapture for large file measurements"]
    fn benchmark_large_snapshots() {
        for count in [5_000_000, 10_000_000] {
            let mut data = "001\tvalue\n".repeat(count - 1);
            data.push_str("999\tlast");
            let start = std::time::Instant::now();
            let mut snapshot = Snapshot::create(&data).unwrap();
            let create = start.elapsed();
            drop(data);
            let start = std::time::Instant::now();
            let last = snapshot.read(count / PAGE_ROWS - 1).unwrap();
            assert_eq!(last.lines().count(), PAGE_ROWS);
            assert!(last.ends_with("999\tlast"));
            let read = start.elapsed();
            let start = std::time::Instant::now();
            assert_eq!(snapshot.query("last", None, false, None, &OPEN).unwrap(), 1);
            assert_eq!(snapshot.read(0).unwrap(), "999\tlast\n");
            println!(
                "{count} rows: snapshot {create:?}, last page {read:?}, filter {:?}",
                start.elapsed()
            );
        }
    }

    #[test]
    fn filter_without_sort_pages_in_original_order() {
        let data = "match\t0\nskip\t1\n".repeat(PAGE_ROWS) + "MATCH\tlast";
        let mut snapshot = Snapshot::create(&data).unwrap();
        assert_eq!(
            snapshot.query("match", None, false, None, &OPEN).unwrap(),
            2
        );
        assert_eq!(snapshot.read(1).unwrap(), "MATCH\tlast\n");
        assert_eq!(snapshot.read(0).unwrap(), "match\t0\n".repeat(PAGE_ROWS));
    }

    #[test]
    fn filters_all_pages_and_preserves_ties_in_descending_text_order() {
        let text = "no\t1\n".repeat(PAGE_ROWS) + "yes\tA\nyes\tb\nYES\tB";
        let mut snapshot = Snapshot::create(&text).unwrap();
        assert_eq!(
            snapshot.query("yes", Some(1), true, None, &OPEN).unwrap(),
            1
        );
        assert_eq!(snapshot.read(0).unwrap(), "yes\tb\nYES\tB\nyes\tA\n");
        assert_eq!(snapshot.query("none", None, false, None, &OPEN).unwrap(), 0);
        assert_eq!(snapshot.query("", None, false, None, &OPEN).unwrap(), 2);
        assert_eq!(snapshot.read(1).unwrap(), "yes\tA\nyes\tb\nYES\tB");
    }

    #[test]
    fn indexing_omits_outputs_and_preserves_cell_positions() {
        let note = serde_json::json!({"paragraphs":[{"text":null},{"text":"df = 1","results":{"msg":[{"data":"large"}]}}]});
        assert_eq!(source_lines(note), ["", "df = 1"]);
    }

    #[test]
    fn sends_table_metadata_without_notebook_data() {
        let note = serde_json::json!({"paragraphs":[{},{"results":{"msg":[
            {"type":"TEXT","data":"ignore"}, {"type":"TABLE","data":"a\tb\r\n01\tprivate"}
        ]}}]});
        let (table, mut snapshot) = tables(note).unwrap().pop().unwrap();
        assert_eq!(
            serde_json::to_value(table).unwrap(),
            serde_json::json!({"id":0,"cell":2,"headers":["a","b"],"pages":1,"total":1})
        );
        assert_eq!(snapshot.read(0).unwrap(), "01\tprivate");
    }

    #[test]
    fn reads_pages_out_of_order_without_splitting_utf8_or_blank_rows() {
        let first = "01\t\u{e9}\r\n\n".repeat(PAGE_ROWS / 2);
        let mut snapshot = Snapshot::create(&(first.repeat(2) + "last\t")).unwrap();
        assert_eq!(snapshot.read(2).unwrap(), "last\t");
        assert_eq!(snapshot.read(1).unwrap(), first);
        assert_eq!(snapshot.read(0).unwrap(), first);
        assert!(snapshot.read(3).is_err());
        assert!(Snapshot::create(&first).unwrap().read(1).is_err());
    }
}
