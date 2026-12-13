use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

const PAGE_ROWS: usize = 100;

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct QueryOptions {
    numeric: bool,
    filter_column: Option<usize>,
}

enum Key {
    Text(String),
    Number(f64),
    Invalid,
}

impl Key {
    fn new(value: &str, numeric: bool) -> Self {
        if !numeric {
            return Self::Text(value.to_lowercase());
        }
        match value.trim().parse::<f64>() {
            Ok(n) if n.is_finite() => Self::Number(n),
            _ => Self::Invalid,
        }
    }

    fn compare(&self, other: &Self, descending: bool) -> std::cmp::Ordering {
        let order = match (self, other) {
            (Self::Text(a), Self::Text(b)) => a.cmp(b),
            (Self::Number(a), Self::Number(b)) => a.partial_cmp(b).unwrap(),
            (Self::Invalid, Self::Invalid) => return std::cmp::Ordering::Equal,
            (Self::Invalid, _) => return std::cmp::Ordering::Greater,
            (_, Self::Invalid) => return std::cmp::Ordering::Less,
            _ => unreachable!("All keys use the same sort mode"),
        };
        if descending {
            order.reverse()
        } else {
            order
        }
    }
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
            if closed.load(Ordering::Relaxed) {
                return Err(io::Error::other("Result closed"));
            }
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
                    let key = Key::new(field(c), options.numeric);
                    rows.push((key, offset));
                } else {
                    offsets.push(offset);
                }
            }
            offset += size as u64;
        }
        if column.is_some() {
            rows.sort_unstable_by(|(a, i), (b, j)| a.compare(b, descending).then(i.cmp(j)));
            offsets = rows.into_iter().map(|(_, offset)| offset).collect();
        }
        self.order = Some(offsets);
        Ok(self.response(counts))
    }

    fn response(&self, counts: bool) -> Value {
        let matches = self.order.as_ref().map_or(self.total, Vec::len);
        let pages = matches.div_ceil(PAGE_ROWS);
        if !counts {
            return Value::from(pages);
        }
        serde_json::json!({"pages": pages, "matches": matches})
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
    client: tauri::State<'_, super::SidecarState>,
    params: Value,
    connection_id: String,
) -> Result<Vec<String>, String> {
    let note =
        super::call_sidecar(&client, "zeppelin.note.get", params, Some(&connection_id)).await?;
    Ok(source_lines(note))
}

#[tauri::command]
pub async fn inspect_tables(
    state: tauri::State<'_, Pages>,
    client: tauri::State<'_, super::SidecarState>,
    params: Value,
    connection_id: String,
) -> Result<Vec<Table>, String> {
    let note =
        super::call_sidecar(&client, "zeppelin.note.get", params, Some(&connection_id)).await?;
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
pub fn close_result(state: tauri::State<'_, Pages>, id: u32) {
    state.close(id);
}

#[cfg(test)]
mod tests {
    use super::*;
    static OPEN: AtomicBool = AtomicBool::new(false);

    #[test]
    fn numeric_order_uses_finite_f64_and_preserves_rounded_ties() {
        let mut snapshot =
            Snapshot::create("9007199254740993\n10\n 2 \n-1e3\n9007199254740992").unwrap();
        snapshot
            .query(
                "",
                Some(0),
                false,
                Some(QueryOptions {
                    numeric: true,
                    filter_column: None,
                }),
                &OPEN,
            )
            .unwrap();
        assert_eq!(
            snapshot.read(0).unwrap(),
            "-1e3\n 2 \n10\n9007199254740993\n9007199254740992\n"
        );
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
                        filter_column: None,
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
        let mut snapshot = Snapshot::create(&(first.clone() + "last\t")).unwrap();
        assert_eq!(snapshot.read(1).unwrap(), "last\t");
        assert_eq!(snapshot.read(0).unwrap(), first);
        assert!(snapshot.read(2).is_err());
        assert!(Snapshot::create(&first).unwrap().read(1).is_err());
    }
}
