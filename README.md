# Central Data

Central Data is a macOS desktop app for looking into big-data services. It needs macOS 13.3 or later.
It can preview local files and query remote services.
Open a CSV, TSV, JSON Lines, Parquet, ORC or Avro file to read 200 rows at a time.
Use **Previous** and **Next** to change pages. Sorting applies to the current page.
ORC can seek to a row. The other readers skip earlier records on each request.

## Connections

Add a connection for Spark History, Spark Standalone, YARN, Flink, HDFS, SFTP, local files, Hive Metastore, AWS Glue, AWS EMR, Kafka, S3, Azure Blob Storage or Zeppelin.
For HTTPS and TLS, the app also trusts the certificates that you or your administrator trust for TLS on this Mac.
The app does not support a Kerberos login.
A trust with a limit, for example to one host name, does not count.
Passwords and secret keys stay in the macOS keychain. The app reads the keychain only for a connection with a login.
**Settings > Export** writes the connections and groups to a JSON file without passwords and secret keys.
**Import** adds the new connections of such a file. It does not change the connections that you have.
**Check connections** on the start page tests all enabled connections, at most 4 at the same time, and shows the result next to each connection.
The app starts this check only when you select it, because a check can cause a keychain prompt.
The start page also shows the notes and local files that you opened last. **Clear** empties this list.

Downloads and uploads of HDFS, SFTP, S3 and Azure files show their progress in the status bar. The X next to the progress stops the transfer.
The delete of an SFTP, S3 or Azure folder shows the number of deleted items, and the X stops it. The deleted items stay deleted.
After a stop, an upload of more than one file starts no other file.

**Download…** in the menu of an HDFS, SFTP, S3 or Azure folder saves its files and subfolders to a new folder with the same name. The app does not replace a local folder or file.
The app downloads up to 4 files at the same time. A file that fails does not stop the other files, but the app starts no other file after 5 failures in a row. After a stop, the complete files stay.
If the disk ignores the case of names, it cannot keep remote folders such as `Data` and `data` apart. The app then saves the files of only one of them, and reports the other files as failures.
The app does not save links to folders, broken links and special items such as sockets. The message at the end gives their number. The app does not create empty folders.

To download or delete several items together, select them with Cmd+click, Shift+click or Cmd+A, and open the menu of the selection. A download saves the files directly in the chosen folder, and each folder in a new folder. If one of these folders exists already, the app saves nothing. A delete asks one time for a confirmation.

To upload a folder of this Mac, select **Upload > Folder…** in an open HDFS, SFTP, S3 or Azure folder, or drop the folder there. After a confirmation, the app uploads its files and subfolders to a new folder with the same name. If this name exists already, the app uploads nothing of that folder.
The rules for failures, stops and links are the same as for a download. S3 and Azure do not get empty folders. The limit is 10,000 files for each folder, and the app leaves out `.DS_Store` files.

To keep a folder of an HDFS, SFTP, local, S3 or Azure connection near, open it and click the pin next to its path, or select **Pin Folder** in its menu.
The sidebar shows the pinned folders below their connection. The search (Cmd+K) also finds them.

You can type or paste a path in the path field, also the address of a file or a full address such as `hdfs://namenode:8020/warehouse/orders` or `s3a://bucket/orders`. For a file, the app opens its folder and selects the file.
The search (Cmd+K) also accepts a full address, and it shows each connection that can open it.
You can also paste a link from the browser: the link of a Zeppelin note, for example `http://zeppelin:8080/#/notebook/2A94M5J1Z`, of an HDFS folder, or of a YARN, Spark or Flink application, for example `http://resourcemanager:8088/cluster/app/application_1700000000000_0042`.

Connections to HDFS, YARN, Spark, Flink and Zeppelin, and S3 connections with an endpoint, can use an SSH tunnel. Select **Enable tunneling** and enter the SSH host.
The app forwards the host and port of the server through the `ssh` program, with the SSH keys, the SSH agent and `~/.ssh/config` of this Mac.

The address of an HDFS, YARN, Spark, Flink, Zeppelin, Kafka, schema registry or Hive Metastore server does not need a scheme or a port, for example `namenode:9870` or `namenode`.
The app adds the usual port of the service. It also adds `thrift://` for a Hive Metastore and `http://` for the other services, but no scheme for Kafka. For https, start the address with `https://`. The usual TLS ports of HDFS and YARN use https without it.
You can also paste the address of a web page of the service, for example `http://namenode:9870/dfshealth.html#tab-overview`. The app removes the page if it is clearly a page of the service. It keeps the path of a proxy, for example `https://gateway/yarn/cluster`.
Do not put a login in the address. The app saves addresses without encryption.
The app does not add a port to an address that starts with `http://` or `https://`. The endpoint of an S3, Glue, EMR or Azure connection must start with `http://` or `https://`.

Behind Apache Knox, use the address of the topology, and enter your login in the extended settings. For the topology `sandbox`, these are:

- **HDFS:** `https://knox:8443/gateway/sandbox`
- **YARN:** `https://knox:8443/gateway/sandbox/yarn`
- **Spark:** `https://knox:8443/gateway/sandbox/sparkhistory`
- **Zeppelin:** `https://knox:8443/gateway/sandbox/zeppelin`. For live output, the administrator must enable WebSockets in Knox.

- **HDFS:** Browse, preview and download files and folders. Previews show CSV, TSV and JSON Lines files as a table, also with gzip. **Table** and **Text** change the view of these files. A `.json` file opens as text. Previews also open gzip text. **New folder**, **Rename**, **Change Permission** and **Delete** change the cluster.
  If the cluster has two NameNodes, set the second address in **Second NameNode URL**. The app uses the active one.
  A delete asks for confirmation.
  An upload goes to a temporary file in the same folder first. Thus, if you stop an upload that replaces a file, the old file stays.
  HDFS, S3 and Azure previews of Parquet, ORC, Avro, CSV, TSV and JSON Lines files above 64 MB read only the necessary parts of the file.
  A preview of a Parquet, ORC or Avro file stops when its rows have 32 MB of text and binary values. A note tells you when rows are missing.
- **SFTP:** Browse, preview and download the files and folders of a server in the same view as HDFS. The view opens in your home folder. Enter an absolute path or a path that starts with `~/` to open a different folder.
  Enter the SSH host. The app uses the `ssh` program with the SSH keys, the SSH agent and `~/.ssh/config` of this Mac. It cannot ask for a password.
  **Upload**, **New folder**, **Rename**, **Change Permission** and **Delete** change the server. You can also drop files on the open folder.
  A delete asks for confirmation. The delete of a folder also deletes all its content. The delete of a link does not delete its target.
- **Local:** Browse and preview the files of this Mac in the same view as HDFS. **Show in Finder** shows an item in its folder. For a link, it shows the target of the link. This view cannot change files.
  The view opens in your home folder, or in the start folder of the connection.
  The limits of the previews are the same as for HDFS.
  If macOS refuses the access to a folder, allow it in **System Settings > Privacy & Security > Files and Folders**.
- **YARN:** Filter applications by state. **Stop** ends an application after confirmation. **Move to Queue…** in the menu of an active application moves it to a different queue. A cluster without a login needs a **YARN user** in the connection for these changes. Some clusters also need it to read data.
  If the cluster has two ResourceManagers, set the second address in **Second ResourceManager URL**. The app uses the active one.
  **Logs** shows the log files of the application master and of the running containers. For the logs of a finished application, set the JobHistory URL if the cluster moves them there.
  **Attempts** has a link to the logs of each attempt.
  Double-click a queue to see its applications and the applications of the queues below it.
  For a Spark application, **Open in Spark** shows it in a Spark History connection.
- **Spark Standalone:** See the applications, drivers and workers of a standalone cluster. Use the URL of the master web UI, for example `master:8080`.
  **Stop** ends an application or a driver after confirmation. The master refuses this if its setting `spark.ui.killEnabled` is `false` or if your user has no permission.
  **Open in Spark** shows an application in a Spark History connection.
  A standby master has no data. Use the address of the active master.
- **Flink:** See the jobs with their vertices, exceptions and checkpoints, the task managers, and the log files of the JobManager and the task managers.
  For each vertex of a running job, **Busy** and **Backpressure** show the values of the busiest subtask. A vertex that is almost 100 % busy slows the vertices before it.
  **Stop job** cancels a job after confirmation, and makes no savepoint.
  **Savepoint…** makes a savepoint of a running job, or stops the job with a savepoint. If you give no folder, Flink uses the default folder of the cluster.
- **Hive Metastore:** Browse databases, tables, columns, properties and partitions. The **DDL** tab shows the `CREATE TABLE` statement, and **View SQL** shows the SQL of a view, also of a Trino or Athena view. This view is read-only.
  It shows the newest 10,000 partitions of a table. **Copy SELECT** in the menu of a partition copies a query for this partition. The menu of a table has **Copy Full Name** and **Copy SELECT**, and the menu of a column has **Copy Column List**. **Open location** shows the files of a table in an HDFS, S3 or Azure connection.
  Kerberos, TLS and HTTP transport are not supported.
- **AWS Glue:** Browse the Data Catalog in the same view as a Hive Metastore. This view is read-only.
  Use an access key, an AWS profile or the default AWS credentials of the Mac.
  Glue, EMR, S3 and Azure connections can use a proxy. The login of an SSO or role profile does not use this proxy setting.
- **AWS EMR:** See the clusters of EMR on EC2 with their details, steps and instances. This view is read-only.
  **Open logs** shows the log folder of a cluster in an S3 connection for the bucket of the logs. **Open step logs** shows the log folder of one step.
  The login is the same as for AWS Glue. It needs the permissions `elasticmapreduce:ListClusters`, `DescribeCluster`, `ListSteps`, `ListInstanceGroups` and `ListInstanceFleets`.
  For a cluster with instance fleets, the numbers of the instances are capacity units.
  The view does not refresh automatically, because EMR has low request limits. EMR Serverless and EMR on EKS are not supported.
- **Kafka:** Browse topics, partitions, messages and consumer groups with their lag.
  The message list also shows the messages of aborted and open transactions.
  The list of topics marks topics with missing replicas, and topics with a partition that has no leader.
  **New topic…** creates a topic with optional settings. Without a number of partitions or replicas, the broker uses its default values.
  **Delete Topic…** in the menu of a topic deletes it with all its messages after confirmation. Kafka deletes in the background, so the list can show the topic again for a short time.
  **Add Partitions…** in the same menu gives a topic more partitions. After that, messages with the same key can go to a different partition. Kafka cannot remove partitions.
  The **Config** tab of a topic shows the settings that differ from the Kafka defaults. It also tells a time or a size in plain units, for example `7 d`. **Add setting…** sets one more, a double-click edits a setting, and **Reset to Default…** in the menu removes its value from the topic. A setting of the broker has no such reset.
  Double-click a group in the **Consumers** tab of a topic to open it in **Consumer groups**. A double-click on a partition of a group opens its topic. **Show Unread Messages** in its menu loads the messages from the committed offset of the group. The view can refresh automatically, but it does not load messages again.
  The app does not list the share groups of Kafka 4 and the groups with `group.protocol=streams`.
  Double-click a partition of a topic to load its messages. **Send Copy…** in the menu of a text message sends the same message again, with changes if you want.
  **Send message…** sends one message as text, with an optional key, partition and headers, or a message without a value (tombstone). It does not encode the message with a registry schema.
  **Reset offsets…** moves a consumer group to the start, the end or a time, for all partitions of one topic. Stop the consumers of the group first.
  **Reset Offset…** in the menu of a partition moves only this partition, also to a specific offset, for example to skip a message that a consumer cannot read.
  **Delete group…** deletes a consumer group without active members, with its committed offsets. Consumers with this group ID then start from their default position.
  The menu of a message copies it as JSON, or copies all loaded messages as JSON Lines.
  **Follow new** in the start list of the **Messages** tab reads the newest messages again every 2 seconds, while the tab is visible, until you click **Stop**.
  Read messages from an offset or a time, and search for text in the keys and values. A search reads for up to 20 seconds.
  It supports TLS and SASL with PLAIN, SCRAM-SHA-256 and SCRAM-SHA-512. With the URL of a schema registry, it decodes Avro, Protobuf and JSON Schema messages and shows the schemas.
  For an Apicurio registry, use the address of its Confluent API, for example `http://apicurio:8080/apis/ccompat/v7`.
- **S3:** Browse, preview and download objects and folders. Previews show the same files as the HDFS previews. **Upload**, **New folder**, **Rename** and **Delete** change the bucket. The menu has presets for Alibaba OSS, Cloudflare R2, DigitalOcean Spaces, Google Cloud Storage, Linode, MinIO, Tencent COS and Yandex. Other S3-compatible servers work with their endpoint.
  With an SSH tunnel, enter the endpoint as the SSH host sees it, for example `http://minio.internal:9000`. The connection then does not use its proxy setting.
  A temporary link has this endpoint and does not use the tunnel.
  You can also drop files on the open folder. A delete asks for confirmation. The delete of a folder deletes all objects whose key starts with its path.
  **Rename** works for one object of up to 5 GB. S3 copies the object, and then the app deletes the old one. The copy gets the default access list (ACL).
  On AWS, the delete stops if a different program changed the old object. On other servers, a change directly before the delete can be lost.
  Select a folder and click **Calculate Size** to see the number of its objects, their total size and the time of the last change.
  **Copy Temporary Link** gives a link that reads one file for one hour without a login. With a role or SSO profile, the link can end earlier, and the app tells the time.
  Use an access key, or enter the name of an AWS profile, SSO profiles included.
  Without both, the app uses the default AWS credentials of the Mac.
- **Azure Blob Storage:** Browse, preview and change the blobs of one container in the same view as S3.
  Enter the storage account, the container, and an account key or a SAS token. A login with Microsoft Entra ID is not possible yet.
  The endpoint is optional. Enter it for a national cloud or for Azurite, without a SAS token.
  A SAS token can do only what its permissions allow, and only until its end time. **Copy Temporary Link** needs the account key.
  **Rename** works for one blob. Azure copies the blob, and then the app deletes the old one.
- **Spark History:** Browse applications, jobs, stages, executors and SQL queries.
  Right-click an executor or a task and select **Open Log** or **Open Executor Log** to read its log.
  Select a stage to see the failure reason, the slowest tasks and the distribution of the task times.
  In the **Environment** tab, **Compare with…** shows the settings that differ from a second application.
  The **Insights** tab lists common problems, for example failed stages, lost executors, spill and long garbage collection.

Use Command+K to find connections, tabs, commands, recent notes and files, and the notes, Spark applications, YARN applications, EMR clusters,
Kafka topics, Hive and Glue tables, and Flink jobs that the app loaded before.
Use Shift+Command+T to open the last closed tab again.
Drag a tab to move it, or press Option+Shift+Left or Option+Shift+Right on a focused tab.
Press Command+F to go to the filter or the search of the open tab.
In a table, Command+C copies the selected rows as tab-separated text.
Press Command+/ or select **Help > Keyboard Shortcuts** to see all shortcuts.
Right-click a row of a table and select **Export All Rows as CSV…** to save the loaded rows that match the filter, with the visible columns.
Paste an application ID of YARN, or the full name of a table such as `sales.orders`, to open it also when its list is not loaded.
In a log view, **Save** (the arrow button) writes the complete log to a file, not only the loaded part. For a log of more than 200 MB, it writes the last 200 MB.

If a request fails, use **Settings > Show in Finder** to open the log files. They contain warnings and errors only.
Read them before you share them. A message from a library can contain a host name.

## Zeppelin notebooks

Right-click a notebook to rename, duplicate, export or delete it, or to copy its link. **Duplicate…** copies the cells and their output on the server.

In the notebook browser, click **Search declarations**. **Index notes** then reads each listed notebook in order.
This is optional. The sidecar reads full notes. Only cell text goes to the indexer. The tab keeps declaration names
and cell numbers in memory. Select a hit to open its notebook at the cell. Use **Clear index** to discard it.
Search results appear as the scan progresses. **Stop indexing** clears partial results,
ignores the current response and stops further requests.
Local cell saves and changes to the note list clear the index. Scan again after remote edits.
Filter by declaration name or notebook path. **Retry unavailable notes** reads only the notes
that failed during the last scan. In a notebook, **Find** supports **Match case** and **Whole word**.
These options also apply to **Replace selected** and **Replace all…**.
In **Usages**, select **All open notes** to search the current connection. Select a match to open its cell.
**All text** matches complete names with the same case, including comments and strings.
Select **Python code**, **Scala code** or **SQL code** to skip comments and strings recognized by
the editor parser. SQL code matches either case. The other modes preserve case.
These searches do not distinguish different variables with the same name.

To read saved results without loading an editor, right-click a notebook and select
**Inspect Saved Tables on Disk**. The app stores the tables in temporary files without encryption.
Choose a table, enter a page number or select **Next**. The app reads up to 100 rows at a time.
Use **Apply** to filter one column or all columns across all pages. Check the number of matching rows.
Text order is the default. **Exact number** compares decimal digits without rounding to floating point.
**Date or timestamp** accepts ISO timestamps and dates. Missing time zones use UTC.
Empty or invalid numbers and dates sort last. Use a second column to order equal values.
**Export CSV** writes all matching pages in the applied order. Select **Apply** before exporting changes.
Closing the inspector requests cancellation during scans, sorting and export.
**Reset** restores the original order. **Close tables** releases the files.
The JVM and Rust still decode the notebook. The WebView receives headers and requested pages only.
Sorting holds the keys and matching offsets in native memory.

Under **More > Data Explorer**, use **Compare** to check two local schemas by exact column
name, type and partition flag. **Queries** shows up to 50 successful Spark SQL runs with
finish times and at most 32,768 characters each. This history stays in the open tab.
In **Catalog**, **Definition** prepares `SHOW CREATE TABLE`. **Plan** explains the 20-row
preview. Check the generated SQL before you select **Add and run**.
The plan view flags joins, exchanges and single partitions for review. These are not measured costs.
In **Plans**, select two saved Spark SQL `EXPLAIN FORMATTED` plan tables. Review the added and
removed lines and checks. A changed operator ID does not establish a change in performance.
**Queries** compares the duration of identical SQL when both runs have start and finish times.
**DataFrame** shows a path inferred from simple assignments in notebook order. It is not a runtime graph.
In **Spark activity > Performance**, select a stage to compare input and shuffle bytes.
The sample includes up to 500 attempts. The skew check needs five successful partitions.
Run `orders.printSchema()` in a separate Spark or PySpark cell. Type `orders.select("`
to see top-level column suggestions from that saved output. Run the schema cell again if the frame changes.
The editor can follow simple assignments with `select`, `drop` and `withColumnRenamed` and literal column names.
It also follows simple aliases, casts, literal columns, `selectExpr` projections,
inner and left joins on named keys, and common grouped aggregates. Dynamic expressions can stop inference.
Simple filters, limits and sorts keep the known fields. Projections keep the requested order.
The editor omits ambiguous names. Grouped numeric operations suggest numeric fields.
Type the name of a struct and a dot inside `select` to see its fields. These are local suggestions.
Option+Enter can insert a missing Spark import in Scala or PySpark when a diagnostic identifies the name.

On macOS, run `node scripts/benchmark.mjs` for a synthetic 1,000-cell notebook or
`node scripts/benchmark.mjs results` for a 100,000-row grid. Keep the WebView visible.
Times are in milliseconds. These tests use Vite, not a release build. The RSS estimate
uses a new WebContent process. Close other WebViews before measuring memory.
Run `node scripts/benchmark.mjs endurance` for ten passes through the notebook.
Use `node scripts/benchmark.mjs endurance 20` for twenty passes.
Use `node scripts/benchmark.mjs idle` to sample WebContent CPU for 15 seconds.
From `src-tauri`, run `CARGO_PROFILE_RELEASE_STRIP=none cargo test --release benchmark_large_snapshots -- --ignored --nocapture`
to check five and ten million short rows. This measures the native snapshot, not network transfer.
With Java 21 and the development JAR, run `node scripts/check-local-zeppelin.mjs PORT NOTE_ID`
against an isolated local Zeppelin server. It compares REST paragraph IDs with ten WebSocket sessions.
It does not run any cells. Run `node scripts/check-release.mjs` after an app build to check the
bundle ID, version, architecture, JAR and packaged runtime against local fixtures.
Run `node scripts/benchmark.mjs million` to render and sort one million rows.
The grid test checks the last page, ten filters and a reset. It samples CodeMirror edits while sorting.
It measures when rows enter the DOM, not when they appear on screen. The endurance test
reports removed cards that WebKit has not yet collected. This count can fall after garbage collection.
For results with at least one million characters, a worker indexes the text and sorts and filters
row positions. The grid reads the visible page from the original text. Charts and clipboard exports
can still use the full result. CSV export converts batches of rows, then writes one file.

Open a notebook and select **More > Language Servers** to set up Python / PySpark or Scala / Spark.
The app downloads the tools to its data folder. It starts a server when you focus a cell of that language.
Python uses basedpyright. Scala uses Metals with Scala CLI and JDK 21.
The first Scala build downloads Spark dependencies. This can take several minutes.
The local type information uses Spark 4.3.0 by default. Use **More > Language Servers > Spark Version**
to match a Spark 3 or 4 cluster. This changes local analysis for all open notes, not the cluster.
Each release has a separate Python environment. Select **Set Up Python** once for each release.
The same menu shows server status and lets you restart a server without closing the notebook.
If an active server exits, the app tries once after 30 seconds while a notebook still uses it.
After an interrupted installation, run **Set Up** again to finish the installation.
Use Scala analysis only with trusted notes. Metals compiles a local copy in the app cache.

- Press Control+Space to get suggestions from the live Zeppelin interpreter and local sources.
  This can start the interpreter. Typing alone does not send a completion request to Zeppelin.
- Type `z` at the start of a code line to see local cell templates. Select a template and press Enter.
  Use Tab and Shift+Tab to move between fields. Repeated fields change together.
  SQL: `zselect` previews rows, `zgroup` counts by key, and `zcte` creates a common table expression.
  PySpark and Scala: `zread` reads a Spark table, `zshow` previews a DataFrame, `zgroup` counts by key,
  and `zview` registers a temporary view. Inserting a template does not run the cell.
  Open **More > Cell Templates** to create, edit or delete local templates. Use lowercase shortcuts
  that start with `z`. Use `${1:name}` for a field and `${0}` for the final cursor.
  Templates are shared across notebooks on this device. Do not put secrets in them.
- In Python, PySpark or Scala, select one expression and press Command+Option+V to extract it
  above the current line. Type to change both names. Command+Option+T wraps the selected lines in
  an `if` block and selects its condition. These are text edits. Check indentation and evaluation
  order before you run the code. Command+Z undoes the edit.
- SQL uses local Spark SQL keywords, tables and views from the note, and columns from successful `SELECT * FROM table` results.
  Run `SHOW DATABASES`, `SHOW TABLES`, `SHOW VIEWS`, `SHOW FUNCTIONS`, `SHOW COLUMNS` or `DESCRIBE` in a SQL cell
  to add those names to completion. For example, after `DESCRIBE db.orders`, type `o.` in `SELECT o. FROM db.orders AS o`.
  The editor reads results in this note. It does not run hidden catalog queries.
  Open **More > Data Explorer** to browse these results. The `SHOW` buttons and **Add and run** each
  append a visible `%spark.sql` cell and execute it. Choose a catalog, database and table to inspect
  its schema, list partitions or preview 20 rows. Generated cells remain in the notebook and participate in Run All.
  Open **Workspace** to search tables and columns from completed `%spark.sql` metadata queries.
  Expand a database and a table to see column types and partition keys. **Save metadata** keeps a local
  snapshot for this connection and note. It includes qualified table names and schema fields, not preview
  rows, comments, partition values or temporary views. The limit is 512 KiB. The app does not encrypt it.
  **Clear local copy** removes the snapshot. Current notebook results remain available.
  The app removes snapshots when you change the connection URL, account or SSH host.
  Open **Databases** in the left rail to search saved schemas without opening a notebook.
  Turn on **Share for completion** to use a snapshot in other Spark SQL notes on the same connection.
  Local metadata takes priority. The latest shared snapshot wins for each table. Saving again stops sharing.
  In Spark SQL, type `FROM ` or `JOIN ` to see known tables and views. Type `o.` to see fields
  for `FROM sales.orders AS o`. Use the same qualified names as the metadata queries.
  Completion also reads CTEs and nested SELECTs. It follows projected columns, aliases and `*`
  through up to 12 nested queries. Give calculated columns an explicit `AS` name.
  After `JOIN sales.customers c ON `, the editor can suggest `o.customer_id = c.customer_id`
  if both schemas contain that name. This is a name match, not a verified relationship.
  Check the key before running the query. The local join helper targets simple statements,
  not subqueries, common table expressions or unions.
  In `%spark.sql`, the editor checks simple SELECT lists for unknown aliases and missing or ambiguous
  columns. It checks table names only for namespaces with a `SHOW TABLES IN` result in this note.
  These local warnings do not block execution. A partial or old schema can cause a false warning.
  In **DataFrame**, select PySpark or Scala. Enter a variable name or choose one from a finished cell.
  The list shows assignments, not verified live DataFrames. The variable must exist in the current Spark session.
  Check the generated code before you run it. Statistics can scan the full dataset.
- Hover over code for help. Press F12 for a definition, Shift+F12 for references, F2 to rename, or Command+P for parameter help.
  Review the first 12 proposed edits before you apply a rename. If a target changes, start again.
  Option+F12 previews the first notebook definition. Command+Option+Z in a renamed cell reverses
  the last rename in that language workspace if all target cells still match.
  Local analysis uses cell order, not execution order.
- Press Shift+Enter or Command+Enter to save and run a cell. Press Escape to select its block.
  In the cell menu, **Run Through This Cell** runs enabled cells from the start through the selected cell.
  **Disable Cell** in the menu of a cell keeps it out of all runs.
  The queue retries status checks, not submissions. It stops after three consecutive failed checks.
  If the queue cannot confirm a start within 60 seconds, check the server before submitting again.
  This time limit does not stop a job that is already running.
  **Save selection** keeps a list of cell IDs on this device. **Restore selection** checks the cells
  without running code. Review the current code and order before you run it.
  If a previous queue lost confirmation, check the server status before submitting another run.
  Command+Shift+D selects the next occurrence. Command+Shift+E expands a syntax selection.
  Command+Option+J toggles a code fold. Add Shift to unfold all blocks. Folding depends on the language parser.
  **More > Copied Text** copies a previous editor selection again. It keeps up to ten selections of
  at most 32,768 characters in this tab only. Clear the list from the same menu.
  Use Command+F to search the cell. Use the up and down arrows at a cell boundary to move between cells.
- Use Command+Shift+F to search the whole notebook, or Command+Shift+O for common declarations.
  Option+Shift+U finds whole-name text matches for the word at the cursor, including declarations
  and comments. Switch to Symbols to find declarations. **Open notes** searches declarations in loaded tabs.
  Use the notebook arrows to return to the
  previous or next code location. The last 50 locations stay in the open tab.
  Use Command+Option+L in a `%sql` or `%spark.sql` cell to format SQL.
  In a Python or Scala cell, use Command+Option+H to show or hide inline hints, or Command+Option+L to format the cell.
  These commands require a server that supports inline hints or range formatting. Edits clear the hints.
  In a PySpark cell, press Option+Enter on an undefined alias, function or type such as `F`, `when` or `StructType` to insert its import.
  In PySpark or Scala, Command+Option+I adds all supported missing Spark imports in the current cell.
  Both import actions require language server diagnostics. Command+Option+O sorts and removes duplicate
  imports in a simple leading Spark import block. It skips mixed, wildcard and conflicting import blocks.
  Command+Z reverses each action in one step. The commands do not run the cell.
  Use the arrow keys to choose a match. Press Enter to jump to it. Replace selected changes one match and supports Undo.
  Replace all… changes all matches of the note after a confirmation, also those that the list does not show. Each cell gets one change with its own Undo.
  Recent lists visited cells. Problems lists failed cells and diagnostics from open editors.

The app uses a WebSocket for output and progress. It polls the REST API if the connection fails
or if the server does not send the requested note within 15 seconds.
Zeppelin 0.12 accepts a WebSocket only from `localhost`, from its own host name and from the addresses in
`zeppelin.server.allowed.origins`. The app shows a message when the server refuses its address.

The app stores unsaved code, titles and their original copies in local WebView storage without app encryption.
Before writing a changed paragraph, the sidecar reads the current title and code from Zeppelin.
If the server already has the requested values, the sidecar skips the write.
If a cell disappears from the server, open the note to inspect its local draft.
**Restore as new cell** adds a copy without running it. Check the new cell before discarding the backup.
**Copy draft** copies the code without adding a new cell. **Discard draft** removes the local copy after confirmation.
After a crash, reopen the note to review the draft. The app also pauses saves and runs for a cell if it detects
a different server edit. Compare the server copy with the editor. **Save local** writes your version to Zeppelin.
**Combine edits** previews independent line changes when the original copy is available.
**Use draft** applies the preview locally. Review the result before selecting **Save local**.
**Use server** discards the local draft. A successful save removes the saved draft.
If the app cannot confirm a save, use **Go to cell** to inspect the current code.
**Retry save** checks the server copy and saves the current draft. It does not run the cell.
Zeppelin does not provide an atomic edit lock. Changes made during a save can still race.

Check cells and select **Run selected** to run them in notebook order. **Run Above** and **Run Below**
in the cell menu exclude the current cell. Queues skip disabled cells and stop on errors, edits to queued code,
or unconfirmed execution. **Stop queue** cancels the current cell and drops the remaining work.
Closing the tab drops the queue but does not cancel a job already on the server.

Select the interpreter name in a cell header to run the cell with a different interpreter or to change the default of the note.
Use **Cell actions > Restart Interpreter** to restart the interpreter of a cell.

Drag the grip in a cell header to reorder cells. **Cell actions** also has **Move Up**, **Move Down**,
**Duplicate Cell**, and **Split at Cursor**. Split keeps the interpreter and inserts the second cell before shortening the first.
A duplicate, a pasted cell and the second part of a split keep the settings of the cell, for example its width and its disabled state.
Drag the right edge of a cell, or use **Cell actions > Width**, to put cells next to each other.
Drag the line below an output to set its height, and double-click the line for the automatic height. Zeppelin stores both sizes.
The app hides the code or the result of a cell when the note hides it in Zeppelin. **Hide Code** and **Hide Result** in **Cell actions** save this choice in the note.
Double-click the output, or select the cell and press Enter, to show hidden code only in your tab.
A long text output scrolls in its own box. During a run, the box follows the newest line until you scroll up.
Check cells and choose **Copy selected**, then **Paste Below** in the same notebook.
Copies include code and titles, not results. They stay in the tab until you copy again or close it.

Open **Cell actions > Local History** to enable revision history for a notebook.
After a successful cell edit, the app keeps the previous code and title in local IndexedDB, up to 20 revisions per cell.
History is off by default. It is not encrypted by the app. Disabling history stops new entries but retains existing ones.
Compare a revision and restore the title, the code, or both as a draft. **Clear cell history** removes that cell's revisions.

For failed Spark cells, the notebook shows the last reported cause above the original output.
When the text includes one application ID, use the links for the matching Spark History server to open jobs and stages.
Open **More > Spark Activity** and choose a Spark History server and a running application.
The panel refreshes every 10 seconds while the notebook tab is active. It shows data for the whole application,
not only this notebook. **This note** filters jobs by the Zeppelin job group. Select a cell number to jump to its code.
Jobs without a matching note and cell ID do not appear in this filter. Updates depend on the event logs available to the History server.
Select **Performance** to rank the top 10 stage attempts in the application by total executor time,
shuffle reads or writes, disk spill, or failed tasks. Select a stage to request up to 500 task attempts.
The panel compares positive durations of successful attempts. It flags the slowest task if its duration
is at least three times the median of five or more timed successes. This does not prove data skew.
Select **Refresh tasks** to update the sample.
Rank stages by GC time, shuffle fetch wait or shuffle write time to inspect delays.
**Executors** ranks up to 20 workers by failures, storage use, GC or shuffle bytes.
Use **Removed only** to read reported removal reasons. A removal does not always mean a failure.
Storage use is the share of Spark storage capacity, not total JVM heap use.

Open **More > Run History** to see recent, slow or failed runs. Select a run to go to the cell.
The times of cells and runs use the time zone of the settings. The hint of a time shows the clock of the server. If the app does not know the time zone of the server, it shows the clock of the server.
**Timeline** shows overlapping runs. **By cell** shows success counts and durations.
**Above median** compares each success with at least three earlier successes in that cell.
Enter a cell number to filter the list. Select **Stopped** to see cancelled attempts.
The tab keeps up to 100 runs with valid timestamps. It starts with the last result for each cell.
Duration changes compare successful runs of the same cell, even if the code changed.
By default, closing the tab clears history. Select **Keep run times on this device** to save
cell IDs, times and statuses without code or output. Clear the checkbox to remove the local copy.
For matching Python, Scala and Spark SQL errors, use **Go to line** in the output or open **Problems**.
Scala console errors need a unique matching source line. The output suggests checks for common Spark SQL errors.
History links omit job or stage numbers when the error lists more than one.

Table results show 100 rows per page. Filter one column or the whole result and click a header to sort.
A result opens with the bar, line, area or pie chart that the note has saved, if the app can draw it.
Your choice of a chart and its columns goes to the note, so it is the same after a restart and on the Zeppelin page.
Charts show the first 5,000 matching rows by default. For larger results, select **Evenly spaced rows**
to sample the full range in display order. Neither preview aggregates the omitted rows.
Blank and invalid chart values do not count as zero.
For a bar or a line chart, **Split** draws one series for each value of a column.
A chart adds up the rows with the same X value in each series.
A chart shows the seven largest series or slices, and one more for the others.
This limit does not change the grid or the export.
**Save image** saves the chart as a PNG file.
Enter a page number to jump to it. The grid builds row controls only for the current page.
Sorting uses natural text order. Filtering, sorting and table exports include all matching pages.
Drag across cells on one page to select a rectangle. Or focus the table and press an arrow key.
Shift-click or use Shift+Arrow to extend the selection.
Command+C copies the selected values as tab-separated text without headers. Escape clears the selection.
Use **Copy as** for JSON objects, a Python list of rows, Markdown or Spark SQL INSERT text.
All cell values stay strings. JSON adds suffixes to duplicate names. INSERT requires unique column names.
Replace `target_table` and check column types before use. Copying SQL does not run it.
The summary shows the range size, numeric count, sum and average. It ignores empty cells and nonnumeric text.
Shift-click another header to add a sort. The numbers show the sort order.
Use **Freeze columns** to keep the first columns visible as you scroll.
**Copy JSON** copies all matching rows in sort order. It keeps visible column names in `columns`
and text values in `rows`, so two columns with the same name keep both values.
Charts use the filtered rows. **Export CSV** saves visible columns from all matching pages in sort order.
For large worker-backed tables, **Disk view** reads 100 rows per page in original order.
This writes an unencrypted temporary snapshot and releases it when you leave the view.
The notebook still holds the original result. **Return to grid** starts a new grid without the old filters.
Large text logs show up to 65,536 UTF-16 code units at first. Select **Show more output** to read the next part.
The export adds an apostrophe before potential spreadsheet formulas.
For more than 10,000 rows, the app sends batches to a temporary file in the chosen folder.
Select **Cancel export** to stop before the final write. The old file stays in place until the new file is ready.

## Architecture

The app has three parts.

- A SolidJS frontend in `src/`. It is built with Vite and TypeScript.
- A Tauri v2 shell in `src-tauri/`. It is written in Rust.
- A Kotlin JVM sidecar in `sidecar/`. It runs the heavy data connectors.

The Rust shell starts the sidecar as a child process.
They talk over stdin and stdout.
The protocol is newline-delimited JSON-RPC 2.0.
One request is one line. One response is one line.
The sidecar also sends one line per live notification. A notification has no request id.
Logs go to stderr only.

The frontend calls the Rust command `sidecar_call`.
Rust adds a request id, writes the line, and matches the response by id.
Requests can run at the same time.

The sidecar is packaged as a fat jar with a trimmed JRE made by `jlink`.
Both are copied into the app bundle under `Resources/sidecar/`.

## Supported methods

| Method | Description |
| --- | --- |
| `system.ping` | Sidecar and Java versions |
| `zeppelin.live.open`, `zeppelin.live.close` | Start or stop a notebook WebSocket session |
| `zeppelin.live.complete` | Request suggestions for a paragraph buffer and cursor |
| `zeppelin.live.interpreters` | List the interpreter names in each group of the server |
| `zeppelin.live.defaultInterpreter` | Change the default interpreter group of the note |
| `zeppelin.live.noteParams` | Save the form values that all cells of the note share |
| `zeppelin.live.event` | Notification with the session id, event type, and data |
| `transfer.cancel` | Stop the download, upload or folder delete with the given `id`. The result tells if the sidecar stopped it |
| `transfer.createFolder` | Create the local `folder`, or all local `folders`, for the download of remote folders. It fails and creates nothing when one of them exists |
| `transfer.localFiles` | List the subfolders and files of the local folder `source` for an upload. For a file, the result has only `folder: false` |
| `transfer.progress` | Notification with the transfer id, the bytes that are done, and the total bytes or null. For a folder delete, it has the number of deleted items and null |
| `file.preview` | Preview parquet, avro, orc, csv, tsv, or JSON Lines files |
| `spark.applications`, `spark.version` | List applications from a Spark History Server, and read its version |
| `spark.application` | Read one application by its ID. The result is null when the server does not have it |
| `spark.jobs`, `spark.stages`, `spark.executors`, `spark.storage`, `spark.environment` | Read the parts of a Spark application |
| `spark.stage.summary`, `spark.stage.tasks` | Distribution of the task times, and the failed or slowest tasks |
| `spark.sql`, `spark.sql.execution` | List SQL queries, and read the plan and metrics of one query |
| `spark.dag.job`, `spark.dag.stage` | Read the graph of a job or stage |
| `spark.logs` | Read driver and executor logs |
| `zeppelin.version`, `zeppelin.notes` | Server version and the list of notes |
| `zeppelin.check` | Check the login of a connection, and read the server version |
| `zeppelin.note.*` | Read, create, rename, delete, import, export, clear, run and stop a note |
| `zeppelin.paragraph.*` | Read, add, change, move, delete, run and cancel a cell |
| `zeppelin.interpreters`, `zeppelin.interpreter.*` | Read, change and restart interpreter settings |
| `zeppelin.repository.*` | List, add and delete interpreter repositories |
| `yarn.version` | Check the address of a YARN ResourceManager, and read its version |
| `yarn.applications` | List applications from a YARN ResourceManager |
| `yarn.application.attempts` | List the attempts of a YARN application and their log links |
| `yarn.containers` | List the running containers of an application attempt |
| `yarn.log.files`, `yarn.log` | List the log files of a container, and read a part of one |
| `yarn.application.kill` | Stop a YARN application |
| `yarn.application.move` | Move a YARN application to a different queue |
| `sparkMaster.state` | Summary, workers, applications and drivers from a Spark standalone master |
| `sparkMaster.application.kill`, `sparkMaster.driver.kill` | Stop an application or a driver, and check that it stopped |
| `flink.overview`, `flink.jobs`, `flink.taskmanagers` | Cluster summary, jobs, and task managers from a Flink JobManager |
| `flink.log.files`, `flink.log` | Log files of the JobManager or a task manager, and a part of one file |
| `flink.job.vertices`, `flink.job.exceptions`, `flink.job.checkpoints` | Details of a Flink job |
| `flink.job.cancel` | Cancel a Flink job without a savepoint |
| `flink.job.savepoint` | Start a savepoint of a Flink job, and optionally stop the job |
| `flink.job.savepoint.status` | Read the status, the location or the failure of a savepoint |
| `yarn.metrics`, `yarn.nodes`, `yarn.scheduler` | Cluster metrics, nodes, and queues from a YARN ResourceManager |
| `hdfs.list`, `hdfs.status`, `hdfs.summary` | Browse HDFS through WebHDFS |
| `hdfs.read`, `hdfs.preview`, `hdfs.download` | Read, preview, and download HDFS files |
| `hdfs.upload`, `hdfs.mkdir`, `hdfs.rename`, `hdfs.setPermission`, `hdfs.delete` | Upload HDFS files, and change files and folders |
| `sftp.home`, `sftp.list` | Read the path of the home folder, and browse an SFTP server |
| `sftp.read`, `sftp.preview`, `sftp.download` | Read, preview, and download SFTP files |
| `sftp.upload`, `sftp.mkdir`, `sftp.rename`, `sftp.setPermission`, `sftp.delete` | Upload SFTP files, and change files and folders |
| `local.home`, `local.list` | Read the path of the start folder, and browse the files of this Mac |
| `local.read`, `local.preview` | Read and preview local files |
| `hive.databases` | List databases from a Hive Metastore |
| `hive.tables` | List tables in a Hive database |
| `hive.table`, `hive.partitions` | Describe a Hive table and list its partitions |
| `glue.databases`, `glue.tables`, `glue.table`, `glue.partitions` | Read the AWS Glue Data Catalog. The results have the same form as the `hive` results |
| `emr.clusters`, `emr.steps` | List one page of the EMR clusters, or of the steps of a cluster |
| `emr.cluster`, `emr.instances` | Describe an EMR cluster, and list its instance groups or instance fleets |
| `kafka.topics`, `kafka.topic` | List topics, and read the partitions and settings of a topic |
| `kafka.topic.create` | Create a topic. The broker gives the default values for absent partitions and replication |
| `kafka.topic.delete` | Delete a topic that is not internal, with all its messages |
| `kafka.topic.setConfig` | Set one setting of a topic that is not internal. Without a value, the setting gets its default value again |
| `kafka.topic.addPartitions` | Increase the number of partitions of a topic that is not internal to a new total |
| `kafka.messages` | Read messages of a topic without a consumer group |
| `kafka.produce` | Send one text message to a topic that exists. The result is its partition and offset |
| `kafka.subjects`, `kafka.schema` | List the subjects of a schema registry, and read a schema |
| `kafka.groups`, `kafka.group` | List consumer groups and their lag |
| `kafka.group.resetOffsets` | Move the offsets of a group without active members to the earliest offset, the latest offset or a time. With `partition`, move only one partition, also to a specific offset |
| `kafka.group.delete` | Delete a group without active members, with its committed offsets |
| `s3.list`, `s3.read`, `s3.preview`, `s3.download` | Browse, preview, and download S3 objects, MinIO supported |
| `s3.folderSize` | Count the objects of an S3 folder and add up their sizes, with up to 20 list requests in one call |
| `s3.upload`, `s3.mkdir`, `s3.rename`, `s3.delete`, `s3.deleteFolder` | Upload and rename S3 objects, create folders, and delete objects and folders |
| `s3.link` | Sign a link that reads one S3 object for one hour |
| `azure.list`, `azure.read`, `azure.preview`, `azure.download` | Browse, preview, and download the blobs of an Azure container |
| `azure.folderSize` | Count the blobs of an Azure folder and add up their sizes, with up to 20 list requests in one call |
| `azure.upload`, `azure.mkdir`, `azure.rename`, `azure.delete`, `azure.deleteFolder` | Upload and rename Azure blobs, create folders, and delete blobs and folders |
| `azure.link` | Sign a link that reads one Azure blob for one hour |

The `download` and `upload` methods of `hdfs`, `sftp`, `s3` and `azure`, and `sftp.delete`, `s3.deleteFolder` and `azure.deleteFolder`, accept an optional `transferId`. With it, they send `transfer.progress`, and `transfer.cancel` can stop them.
A stopped transfer fails with the error code -32011.
The `download` methods save to the file `dest` and replace it. As an alternative, they accept `folder`, the absolute path of a local folder, and `relativePath`, an array of names. They then create the missing folders, and do not replace a file.

## Development setup

You need these tools.

- JDK 21, for example `brew install openjdk@21`
- Rust and Cargo
- Node.js and npm

Useful commands.

```sh
npm install
export JAVA_HOME=$(/usr/libexec/java_home -v 21)   # or /opt/homebrew/opt/openjdk@21
npm run sidecar:build      # build the sidecar fat jar
npm run tauri dev          # run the app in dev mode
npm run tauri build        # build the .app bundle
npm run lint               # check the frontend with ESLint
node scripts/check-release.mjs  # compare JARs and check the bundled JVM against local HTTP fixtures
```

Pass local Parquet or ORC file paths to `node scripts/check-release.mjs` to check the preview readers.

For local checks, set `JAVA_HOME` to Java 21 and build the sidecar first.
Run `python3 scripts/check-local-spark.py` with PySpark installed to check a local driver and a failed poll.
`scripts/check-writers.mjs` modifies a disposable Zeppelin test paragraph on port 18581.
Use it only with the isolated `2CDTEST81` fixture, never with a user notebook.
Run `python3 scripts/check-rollback.py OLD_APP NEW_APP` to swap copies in a temporary folder on macOS.
This checks the bundle contents and Java runtime, not user settings or a GUI launch.
To time an installed language server, use `python3 scripts/benchmark-lsp.py scala /absolute/path/to/metals`
or `python3 scripts/benchmark-lsp.py python basedpyright-langserver --stdio`.
Set `LSP_DECLARATIONS=1000` to check 1,000 declarations in one synthetic file.
The script compares the release JAR with the last sidecar build. Run it before rebuilding the sidecar.

More commands are in `AGENTS.md`.

## Releases

The **Release** workflow builds the app for Macs with Apple silicon and runs `scripts/check-release.mjs` on it.

1. Set the new version in `src-tauri/tauri.conf.json` and commit it.
2. Push a tag with the same version, for example `git tag v0.2.0 && git push origin v0.2.0`.
3. The workflow makes a draft release with the app as a zip file and its SHA-256. Read the draft and publish it.

Start the workflow by hand to build and check the app without a release.

The app has a local signature only. It has no Apple Developer ID and Apple did not notarize it. macOS thus
blocks the first launch of a downloaded copy. Allow it in **System Settings > Privacy & Security**.

## Attribution

Parts of the sidecar come from JetBrains Big Data Tools.
See `third_party/jetbrains-bigdatatools/UPSTREAM.md` for details.
The upstream code is Apache-2.0 licensed.
Modified copies are marked in the file headers.
