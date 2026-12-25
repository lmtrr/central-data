package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.NotImplementedException
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcHandler

object Methods {
    const val PING = "system.ping"
    const val FILE_PREVIEW = "file.preview"
    const val SPARK_APPLICATIONS = "spark.applications"
    const val SPARK_APPLICATION = "spark.application"
    const val SPARK_VERSION = "spark.version"
    const val SPARK_JOBS = "spark.jobs"
    const val SPARK_STAGES = "spark.stages"
    const val SPARK_STAGE_TASKS = "spark.stage.tasks"
    const val SPARK_STAGE_SUMMARY = "spark.stage.summary"
    const val SPARK_EXECUTORS = "spark.executors"
    const val SPARK_ENVIRONMENT = "spark.environment"
    const val SPARK_STORAGE = "spark.storage"
    const val SPARK_SQL = "spark.sql"
    const val SPARK_SQL_EXECUTION = "spark.sql.execution"
    const val YARN_VERSION = "yarn.version"
    const val SPARK_DAG_JOB = "spark.dag.job"
    const val SPARK_DAG_STAGE = "spark.dag.stage"
    const val SPARK_LOGS = "spark.logs"
    const val YARN_APPLICATIONS = "yarn.applications"
    const val YARN_METRICS = "yarn.metrics"
    const val YARN_NODES = "yarn.nodes"
    const val YARN_SCHEDULER = "yarn.scheduler"
    const val HDFS_LIST = "hdfs.list"
    const val HDFS_STATUS = "hdfs.status"
    const val HDFS_SUMMARY = "hdfs.summary"
    const val HDFS_READ = "hdfs.read"
    const val HDFS_PREVIEW = "hdfs.preview"
    const val HDFS_DOWNLOAD = "hdfs.download"
    const val HDFS_UPLOAD = "hdfs.upload"
    const val HDFS_MKDIR = "hdfs.mkdir"
    const val HDFS_RENAME = "hdfs.rename"
    const val HDFS_DELETE = "hdfs.delete"
    const val HDFS_SET_PERMISSION = "hdfs.setPermission"
    const val TRANSFER_CANCEL = "transfer.cancel"
    const val TRANSFER_LOCAL_FILES = "transfer.localFiles"
    const val TRANSFER_CREATE_FOLDER = "transfer.createFolder"
    const val YARN_APPLICATION_ATTEMPTS = "yarn.application.attempts"
    const val YARN_APPLICATION_KILL = "yarn.application.kill"
    const val YARN_APPLICATION_MOVE = "yarn.application.move"
    const val ZEPPELIN_NOTE_EXPORT = "zeppelin.note.export"
    const val ZEPPELIN_NOTE_IMPORT = "zeppelin.note.import"
    const val ZEPPELIN_VERSION = "zeppelin.version"
    const val ZEPPELIN_CHECK = "zeppelin.check"
    const val ZEPPELIN_NOTES = "zeppelin.notes"
    const val ZEPPELIN_NOTE_GET = "zeppelin.note.get"
    const val ZEPPELIN_NOTE_CREATE = "zeppelin.note.create"
    const val ZEPPELIN_NOTE_RENAME = "zeppelin.note.rename"
    const val ZEPPELIN_NOTE_DUPLICATE = "zeppelin.note.duplicate"
    const val ZEPPELIN_NOTE_DELETE = "zeppelin.note.delete"
    const val ZEPPELIN_NOTE_RUN_ALL = "zeppelin.note.runAll"
    const val ZEPPELIN_NOTE_STOP_ALL = "zeppelin.note.stopAll"
    const val ZEPPELIN_NOTE_JOBS = "zeppelin.note.jobs"
    const val ZEPPELIN_PARAGRAPH_ADD = "zeppelin.paragraph.add"
    const val ZEPPELIN_PARAGRAPH_UPDATE = "zeppelin.paragraph.update"
    const val ZEPPELIN_PARAGRAPH_DELETE = "zeppelin.paragraph.delete"
    const val ZEPPELIN_PARAGRAPH_MOVE = "zeppelin.paragraph.move"
    const val ZEPPELIN_PARAGRAPH_RUN = "zeppelin.paragraph.run"
    const val ZEPPELIN_PARAGRAPH_GET = "zeppelin.paragraph.get"
    const val ZEPPELIN_PARAGRAPH_CANCEL = "zeppelin.paragraph.cancel"
    const val ZEPPELIN_INTERPRETERS = "zeppelin.interpreters"
    const val ZEPPELIN_INTERPRETER_RESTART = "zeppelin.interpreter.restart"
    const val ZEPPELIN_INTERPRETER_GROUPS = "zeppelin.interpreter.groups"
    const val ZEPPELIN_SETTING_CREATE = "zeppelin.interpreter.setting.create"
    const val ZEPPELIN_SETTING_UPDATE = "zeppelin.interpreter.setting.update"
    const val ZEPPELIN_SETTING_DELETE = "zeppelin.interpreter.setting.delete"
    const val ZEPPELIN_REPOSITORY_LIST = "zeppelin.repository.list"
    const val ZEPPELIN_REPOSITORY_ADD = "zeppelin.repository.add"
    const val ZEPPELIN_REPOSITORY_DELETE = "zeppelin.repository.delete"
    const val ZEPPELIN_PARAGRAPH_CONFIG = "zeppelin.paragraph.config"
    const val ZEPPELIN_NOTE_CLEAR = "zeppelin.note.clear"
    const val ZEPPELIN_LIVE_OPEN = "zeppelin.live.open"
    const val ZEPPELIN_LIVE_CLOSE = "zeppelin.live.close"
    const val ZEPPELIN_LIVE_COMPLETE = "zeppelin.live.complete"
    const val ZEPPELIN_LIVE_INTERPRETERS = "zeppelin.live.interpreters"
    const val ZEPPELIN_LIVE_DEFAULT_INTERPRETER = "zeppelin.live.defaultInterpreter"
    const val ZEPPELIN_LIVE_NOTE_PARAMS = "zeppelin.live.noteParams"
    val CLOUD_METHODS = listOf("cloud.databricks", "cloud.emr", "cloud.dataproc", "cloud.glue")
}

fun registerHandlers(dispatcher: Dispatcher, mapper: ObjectMapper, notifier: Notifier = Notifier { _, _ -> }) {
    val transfers = Transfers(mapper, notifier)
    val failover = StandbyFailover()
    registerTransfers(dispatcher, mapper, transfers)
    dispatcher.register(Methods.PING, PingHandler())
    dispatcher.register(Methods.FILE_PREVIEW, FilePreviewHandler(mapper))
    dispatcher.register(Methods.SPARK_APPLICATIONS, SparkApplicationsHandler(mapper))
    dispatcher.register(Methods.SPARK_APPLICATION, SparkApplicationHandler(mapper))
    dispatcher.register(Methods.YARN_APPLICATIONS, failover.wrap(YarnApplicationsHandler(mapper)))
    dispatcher.register(Methods.SPARK_VERSION, SparkVersionHandler(mapper))
    dispatcher.register(Methods.SPARK_JOBS, SparkJobsHandler(mapper))
    dispatcher.register(Methods.SPARK_STAGES, SparkStagesHandler(mapper))
    dispatcher.register(Methods.SPARK_STAGE_TASKS, SparkStageTasksHandler(mapper))
    dispatcher.register(Methods.SPARK_STAGE_SUMMARY, SparkStageSummaryHandler(mapper))
    dispatcher.register(Methods.SPARK_EXECUTORS, SparkExecutorsHandler(mapper))
    dispatcher.register(Methods.SPARK_ENVIRONMENT, SparkEnvironmentHandler(mapper))
    dispatcher.register(Methods.SPARK_STORAGE, SparkStorageHandler(mapper))
    dispatcher.register(Methods.SPARK_SQL, SparkSqlHandler(mapper))
    dispatcher.register(Methods.SPARK_SQL_EXECUTION, SparkSqlExecutionHandler(mapper))
    dispatcher.register(Methods.YARN_VERSION, failover.wrap(YarnInfoHandler(mapper)))
    dispatcher.register(Methods.YARN_METRICS, failover.wrap(YarnMetricsHandler(mapper)))
    dispatcher.register(Methods.YARN_NODES, failover.wrap(YarnNodesHandler(mapper)))
    dispatcher.register(Methods.YARN_SCHEDULER, failover.wrap(YarnSchedulerHandler(mapper)))
    dispatcher.register(Methods.HDFS_LIST, failover.wrap(HdfsListHandler(mapper)))
    dispatcher.register(Methods.HDFS_STATUS, failover.wrap(HdfsStatusHandler(mapper)))
    dispatcher.register(Methods.HDFS_SUMMARY, failover.wrap(HdfsSummaryHandler(mapper)))
    dispatcher.register(Methods.HDFS_READ, failover.wrap(HdfsReadHandler(mapper)))
    dispatcher.register(Methods.HDFS_PREVIEW, failover.wrap(HdfsPreviewHandler(mapper)))
    dispatcher.register(Methods.HDFS_DOWNLOAD, failover.wrap(HdfsDownloadHandler(mapper, transfers)))
    dispatcher.register(Methods.HDFS_UPLOAD, failover.wrap(HdfsUploadHandler(mapper, transfers)))
    dispatcher.register(Methods.HDFS_MKDIR, failover.wrap(HdfsMkdirHandler(mapper)))
    dispatcher.register(Methods.HDFS_RENAME, failover.wrap(HdfsRenameHandler(mapper)))
    dispatcher.register(Methods.HDFS_SET_PERMISSION, failover.wrap(HdfsSetPermissionHandler(mapper)))
    dispatcher.register(Methods.HDFS_DELETE, failover.wrap(HdfsDeleteHandler(mapper)))
    dispatcher.register(Methods.YARN_APPLICATION_ATTEMPTS, failover.wrap(YarnAttemptsHandler(mapper)))
    dispatcher.register(Methods.YARN_APPLICATION_KILL, failover.wrap(YarnApplicationKillHandler(mapper)))
    dispatcher.register(Methods.YARN_APPLICATION_MOVE, failover.wrap(YarnApplicationMoveHandler(mapper)))
    registerYarnLogs(dispatcher, mapper, failover)
    dispatcher.register(Methods.ZEPPELIN_NOTE_EXPORT, ZeppelinNoteExportHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_IMPORT, ZeppelinNoteImportHandler(mapper))
    dispatcher.register(Methods.SPARK_DAG_JOB, SparkDagJobHandler(mapper))
    dispatcher.register(Methods.SPARK_DAG_STAGE, SparkDagStageHandler(mapper))
    dispatcher.register(Methods.SPARK_LOGS, SparkLogsHandler(mapper))
    registerHive(dispatcher, mapper)
    registerKafka(dispatcher, mapper)
    registerS3(dispatcher, mapper, transfers)
    registerAzure(dispatcher, mapper, transfers)
    registerSftp(dispatcher, mapper, transfers)
    registerLocal(dispatcher, mapper)
    registerGlue(dispatcher, mapper)
    registerEmr(dispatcher, mapper)
    registerFlink(dispatcher, mapper)
    registerSparkMaster(dispatcher, mapper)
    dispatcher.register(Methods.ZEPPELIN_VERSION, ZeppelinVersionHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_CHECK, ZeppelinCheckHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTES, ZeppelinNotesHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_GET, ZeppelinNoteGetHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_CREATE, ZeppelinNoteCreateHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_RENAME, ZeppelinNoteRenameHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_DUPLICATE, ZeppelinNoteDuplicateHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_DELETE, ZeppelinNoteDeleteHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_RUN_ALL, ZeppelinNoteRunAllHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_STOP_ALL, ZeppelinNoteStopAllHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_JOBS, ZeppelinNoteJobsHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_ADD, ZeppelinParagraphAddHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_UPDATE, ZeppelinParagraphUpdateHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_DELETE, ZeppelinParagraphDeleteHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_MOVE, ZeppelinParagraphMoveHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_RUN, ZeppelinParagraphRunHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_GET, ZeppelinParagraphGetHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_CANCEL, ZeppelinParagraphCancelHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_INTERPRETERS, ZeppelinInterpretersHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_INTERPRETER_RESTART, ZeppelinInterpreterRestartHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_INTERPRETER_GROUPS, ZeppelinInterpreterGroupsHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_SETTING_CREATE, ZeppelinSettingCreateHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_SETTING_UPDATE, ZeppelinSettingUpdateHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_SETTING_DELETE, ZeppelinSettingDeleteHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_REPOSITORY_LIST, ZeppelinRepositoryListHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_REPOSITORY_ADD, ZeppelinRepositoryAddHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_REPOSITORY_DELETE, ZeppelinRepositoryDeleteHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_PARAGRAPH_CONFIG, ZeppelinParagraphConfigHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_NOTE_CLEAR, ZeppelinNoteClearHandler(mapper))
    dispatcher.register(Methods.ZEPPELIN_LIVE_OPEN, ZeppelinLiveOpenHandler(mapper, notifier))
    dispatcher.register(Methods.ZEPPELIN_LIVE_CLOSE, ZeppelinLiveCloseHandler())
    dispatcher.register(Methods.ZEPPELIN_LIVE_COMPLETE, ZeppelinLiveCompleteHandler())
    dispatcher.register(Methods.ZEPPELIN_LIVE_INTERPRETERS, ZeppelinLiveInterpretersHandler())
    dispatcher.register(Methods.ZEPPELIN_LIVE_DEFAULT_INTERPRETER, ZeppelinLiveDefaultInterpreterHandler())
    dispatcher.register(Methods.ZEPPELIN_LIVE_NOTE_PARAMS, ZeppelinLiveNoteParamsHandler())
    Methods.CLOUD_METHODS.forEach { name ->
        dispatcher.register(name, RpcHandler { throw NotImplementedException("Method $name is not implemented yet") })
    }
}
