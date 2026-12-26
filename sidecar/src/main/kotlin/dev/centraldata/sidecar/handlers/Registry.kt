package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.Notifier
import dev.centraldata.sidecar.RpcHandler

fun registerHandlers(dispatcher: Dispatcher, mapper: ObjectMapper, notifier: Notifier = Notifier { _, _ -> }) {
    val transfers = Transfers(mapper, notifier)
    val failover = StandbyFailover()
    dispatcher.register("system.ping", PingHandler())
    dispatcher.register("file.preview", FilePreviewHandler(mapper))
    registerTransfers(dispatcher, mapper, transfers)
    registerSpark(dispatcher, mapper)
    registerSparkMaster(dispatcher, mapper)
    registerYarn(dispatcher, mapper, failover)
    registerYarnLogs(dispatcher, mapper, failover)
    registerHdfs(dispatcher, mapper, transfers, failover)
    registerSftp(dispatcher, mapper, transfers)
    registerLocal(dispatcher, mapper)
    registerS3(dispatcher, mapper, transfers)
    registerAzure(dispatcher, mapper, transfers)
    registerHive(dispatcher, mapper)
    registerGlue(dispatcher, mapper)
    registerEmr(dispatcher, mapper)
    registerFlink(dispatcher, mapper)
    registerKafka(dispatcher, mapper)
    registerZeppelinNotes(dispatcher, mapper)
    registerZeppelinCells(dispatcher, mapper)
    registerZeppelinInterpreters(dispatcher, mapper)
    registerZeppelinLive(dispatcher, mapper, notifier)
}

private fun registerSpark(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("spark.applications", SparkApplicationsHandler(mapper))
    dispatcher.register("spark.application", SparkApplicationHandler(mapper))
    dispatcher.register("spark.version", SparkVersionHandler(mapper))
    dispatcher.register("spark.jobs", SparkJobsHandler(mapper))
    dispatcher.register("spark.stages", SparkStagesHandler(mapper))
    dispatcher.register("spark.stage.tasks", SparkStageTasksHandler(mapper))
    dispatcher.register("spark.stage.summary", SparkStageSummaryHandler(mapper))
    dispatcher.register("spark.executors", SparkExecutorsHandler(mapper))
    dispatcher.register("spark.environment", SparkEnvironmentHandler(mapper))
    dispatcher.register("spark.storage", SparkStorageHandler(mapper))
    dispatcher.register("spark.sql", SparkSqlHandler(mapper))
    dispatcher.register("spark.sql.execution", SparkSqlExecutionHandler(mapper))
    dispatcher.register("spark.dag.job", SparkDagJobHandler(mapper))
    dispatcher.register("spark.dag.stage", SparkDagStageHandler(mapper))
    dispatcher.register("spark.logs", SparkLogsHandler(mapper))
}

private fun registerYarn(dispatcher: Dispatcher, mapper: ObjectMapper, failover: StandbyFailover) {
    fun register(method: String, handler: RpcHandler) = dispatcher.register(method, failover.wrap(handler))

    register("yarn.applications", YarnApplicationsHandler(mapper))
    register("yarn.version", YarnInfoHandler(mapper))
    register("yarn.metrics", YarnMetricsHandler(mapper))
    register("yarn.nodes", YarnNodesHandler(mapper))
    register("yarn.scheduler", YarnSchedulerHandler(mapper))
    register("yarn.application.attempts", YarnAttemptsHandler(mapper))
    register("yarn.application.kill", YarnApplicationKillHandler(mapper))
    register("yarn.application.move", YarnApplicationMoveHandler(mapper))
}

private fun registerHdfs(dispatcher: Dispatcher, mapper: ObjectMapper, transfers: Transfers, failover: StandbyFailover) {
    fun register(method: String, handler: RpcHandler) = dispatcher.register(method, failover.wrap(handler))

    register("hdfs.list", HdfsListHandler(mapper))
    register("hdfs.status", HdfsStatusHandler(mapper))
    register("hdfs.summary", HdfsSummaryHandler(mapper))
    register("hdfs.read", HdfsReadHandler(mapper))
    register("hdfs.preview", HdfsPreviewHandler(mapper))
    register("hdfs.download", HdfsDownloadHandler(mapper, transfers))
    register("hdfs.upload", HdfsUploadHandler(mapper, transfers))
    register("hdfs.mkdir", HdfsMkdirHandler(mapper))
    register("hdfs.rename", HdfsRenameHandler(mapper))
    register("hdfs.setPermission", HdfsSetPermissionHandler(mapper))
    register("hdfs.delete", HdfsDeleteHandler(mapper))
}

private fun registerZeppelinNotes(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("zeppelin.note.export", ZeppelinNoteExportHandler(mapper))
    dispatcher.register("zeppelin.note.import", ZeppelinNoteImportHandler(mapper))
    dispatcher.register("zeppelin.version", ZeppelinVersionHandler(mapper))
    dispatcher.register("zeppelin.check", ZeppelinCheckHandler(mapper))
    dispatcher.register("zeppelin.notes", ZeppelinNotesHandler(mapper))
    dispatcher.register("zeppelin.note.get", ZeppelinNoteGetHandler(mapper))
    dispatcher.register("zeppelin.note.create", ZeppelinNoteCreateHandler(mapper))
    dispatcher.register("zeppelin.note.rename", ZeppelinNoteRenameHandler(mapper))
    dispatcher.register("zeppelin.note.duplicate", ZeppelinNoteDuplicateHandler(mapper))
    dispatcher.register("zeppelin.note.delete", ZeppelinNoteDeleteHandler(mapper))
    dispatcher.register("zeppelin.note.runAll", ZeppelinNoteRunAllHandler(mapper))
    dispatcher.register("zeppelin.note.stopAll", ZeppelinNoteStopAllHandler(mapper))
    dispatcher.register("zeppelin.note.jobs", ZeppelinNoteJobsHandler(mapper))
    dispatcher.register("zeppelin.note.clear", ZeppelinNoteClearHandler(mapper))
}

private fun registerZeppelinCells(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("zeppelin.paragraph.add", ZeppelinParagraphAddHandler(mapper))
    dispatcher.register("zeppelin.paragraph.update", ZeppelinParagraphUpdateHandler(mapper))
    dispatcher.register("zeppelin.paragraph.delete", ZeppelinParagraphDeleteHandler(mapper))
    dispatcher.register("zeppelin.paragraph.move", ZeppelinParagraphMoveHandler(mapper))
    dispatcher.register("zeppelin.paragraph.run", ZeppelinParagraphRunHandler(mapper))
    dispatcher.register("zeppelin.paragraph.get", ZeppelinParagraphGetHandler(mapper))
    dispatcher.register("zeppelin.paragraph.cancel", ZeppelinParagraphCancelHandler(mapper))
    dispatcher.register("zeppelin.paragraph.config", ZeppelinParagraphConfigHandler(mapper))
}

private fun registerZeppelinInterpreters(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register("zeppelin.interpreters", ZeppelinInterpretersHandler(mapper))
    dispatcher.register("zeppelin.interpreter.restart", ZeppelinInterpreterRestartHandler(mapper))
    dispatcher.register("zeppelin.interpreter.groups", ZeppelinInterpreterGroupsHandler(mapper))
    dispatcher.register("zeppelin.interpreter.setting.create", ZeppelinSettingCreateHandler(mapper))
    dispatcher.register("zeppelin.interpreter.setting.update", ZeppelinSettingUpdateHandler(mapper))
    dispatcher.register("zeppelin.interpreter.setting.delete", ZeppelinSettingDeleteHandler(mapper))
    dispatcher.register("zeppelin.repository.list", ZeppelinRepositoryListHandler(mapper))
    dispatcher.register("zeppelin.repository.add", ZeppelinRepositoryAddHandler(mapper))
    dispatcher.register("zeppelin.repository.delete", ZeppelinRepositoryDeleteHandler(mapper))
}

private fun registerZeppelinLive(dispatcher: Dispatcher, mapper: ObjectMapper, notifier: Notifier) {
    dispatcher.register("zeppelin.live.open", ZeppelinLiveOpenHandler(mapper, notifier))
    dispatcher.register("zeppelin.live.close", ZeppelinLiveCloseHandler())
    dispatcher.register("zeppelin.live.complete", ZeppelinLiveCompleteHandler())
    dispatcher.register("zeppelin.live.interpreters", ZeppelinLiveInterpretersHandler())
    dispatcher.register("zeppelin.live.defaultInterpreter", ZeppelinLiveDefaultInterpreterHandler())
    dispatcher.register("zeppelin.live.noteParams", ZeppelinLiveNoteParamsHandler())
}
