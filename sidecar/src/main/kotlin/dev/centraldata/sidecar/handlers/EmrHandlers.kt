package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.optionalText
import dev.centraldata.sidecar.requireText
import software.amazon.awssdk.services.emr.EmrClient
import software.amazon.awssdk.services.emr.model.Cluster
import software.amazon.awssdk.services.emr.model.ClusterSummary
import software.amazon.awssdk.services.emr.model.InstanceCollectionType
import software.amazon.awssdk.services.emr.model.InstanceFleet
import software.amazon.awssdk.services.emr.model.InstanceGroup
import software.amazon.awssdk.services.emr.model.MarketType
import software.amazon.awssdk.services.emr.model.StepSummary
import java.time.Duration

private const val EMR_HOST_PREFIX = "elasticmapreduce"

private data class EmrClusterRow(
    val id: String, val name: String?, val state: String?, val stateReason: String?,
    val createdAt: String?, val readyAt: String?, val endedAt: String?, val normalizedInstanceHours: Int?,
)

private data class EmrClusterPage(val clusters: List<EmrClusterRow>, val marker: String?)

private data class EmrApplication(val name: String?, val version: String?)
private data class EmrTag(val key: String?, val value: String?)

private data class EmrClusterDetail(
    val id: String, val name: String?, val state: String?, val stateReasonCode: String?, val stateReason: String?,
    val createdAt: String?, val readyAt: String?, val endedAt: String?,
    val releaseLabel: String?, val applications: List<EmrApplication>, val logUri: String?, val masterPublicDns: String?,
    val autoTerminate: Boolean?, val terminationProtected: Boolean?,
    val serviceRole: String?, val instanceProfile: String?, val subnetId: String?, val availabilityZone: String?,
    val instanceCollectionType: String?, val tags: List<EmrTag>,
)

private data class EmrStep(
    val id: String, val name: String?, val state: String?, val actionOnFailure: String?,
    val jar: String?, val mainClass: String?, val args: List<String>,
    val createdAt: String?, val startedAt: String?, val endedAt: String?,
    val failureReason: String?, val failureMessage: String?, val failureLogFile: String?,
)

private data class EmrStepPage(val steps: List<EmrStep>, val marker: String?)

private data class EmrInstances(
    val id: String, val name: String?, val role: String?, val market: String?, val instanceTypes: List<String>,
    val requested: Int?, val running: Int?, val state: String?,
)

internal fun registerEmr(dispatcher: Dispatcher, mapper: ObjectMapper) {
    fun register(method: String, read: (EmrClient, JsonNode) -> Any) = dispatcher.register(method, RpcHandler { params ->
        requireNotNull(params) { "params are required" }
        mapper.valueToTree(withEmr(params) { read(it, params) })
    })

    register("emr.clusters", ::clusters)
    register("emr.cluster") { emr, params -> describe(cluster(emr, params)) }
    register("emr.steps", ::steps)
    register("emr.instances", ::instances)
}

private fun <T> withEmr(params: JsonNode, action: (EmrClient) -> T): T {
    val limit = Duration.ofSeconds(timeoutSec(params))
    return withAws(params, "EMR", limit, EMR_HOST_PREFIX) { aws ->
        val builder = EmrClient.builder().region(aws.region).credentialsProvider(aws.credentials)
            .overrideConfiguration { it.apiCallTimeout(limit).addExecutionInterceptor(WebPageCheck(aws.address)) }
        aws.endpoint?.let { builder.endpointOverride(it) }
        aws.httpClient()?.let { builder.httpClientBuilder(it) }
        builder.build().use(action)
    }
}

private fun clusters(emr: EmrClient, params: JsonNode): EmrClusterPage {
    val states = params.path("states").map { it.asText() }
    val page = emr.listClusters {
        if (states.isNotEmpty()) it.clusterStatesWithStrings(states)
        it.marker(params.optionalText("marker"))
    }
    return EmrClusterPage(page.clusters().map(::clusterRow), page.marker())
}

private fun clusterRow(cluster: ClusterSummary): EmrClusterRow {
    val status = cluster.status()
    val reason = status?.stateChangeReason()
    val times = status?.timeline()
    return EmrClusterRow(
        cluster.id(), cluster.name(), status?.stateAsString(), reason?.message() ?: reason?.codeAsString(),
        times?.creationDateTime()?.toString(), times?.readyDateTime()?.toString(), times?.endDateTime()?.toString(),
        cluster.normalizedInstanceHours(),
    )
}

private fun cluster(emr: EmrClient, params: JsonNode): Cluster {
    val id = params.requireText("clusterId")
    return emr.describeCluster { it.clusterId(id) }.cluster() ?: throw UnreadableAnswerException()
}

private fun describe(cluster: Cluster): EmrClusterDetail {
    val status = cluster.status()
    val times = status?.timeline()
    val ec2 = cluster.ec2InstanceAttributes()
    return EmrClusterDetail(
        id = cluster.id(),
        name = cluster.name(),
        state = status?.stateAsString(),
        stateReasonCode = status?.stateChangeReason()?.codeAsString(),
        stateReason = status?.stateChangeReason()?.message(),
        createdAt = times?.creationDateTime()?.toString(),
        readyAt = times?.readyDateTime()?.toString(),
        endedAt = times?.endDateTime()?.toString(),
        releaseLabel = cluster.releaseLabel(),
        applications = cluster.applications().map { EmrApplication(it.name(), it.version()) },
        logUri = cluster.logUri(),
        masterPublicDns = cluster.masterPublicDnsName(),
        autoTerminate = cluster.autoTerminate(),
        terminationProtected = cluster.terminationProtected(),
        serviceRole = cluster.serviceRole(),
        instanceProfile = ec2?.iamInstanceProfile(),
        subnetId = ec2?.ec2SubnetId(),
        availabilityZone = ec2?.ec2AvailabilityZone(),
        instanceCollectionType = cluster.instanceCollectionTypeAsString(),
        tags = cluster.tags().map { EmrTag(it.key(), it.value()) },
    )
}

private fun steps(emr: EmrClient, params: JsonNode): EmrStepPage {
    val id = params.requireText("clusterId")
    val page = emr.listSteps { it.clusterId(id).marker(params.optionalText("marker")) }
    return EmrStepPage(page.steps().map(::step), page.marker())
}

private fun step(step: StepSummary): EmrStep {
    val status = step.status()
    val times = status?.timeline()
    val failure = status?.failureDetails()
    return EmrStep(
        id = step.id(),
        name = step.name(),
        state = status?.stateAsString(),
        actionOnFailure = step.actionOnFailureAsString(),
        jar = step.config()?.jar(),
        mainClass = step.config()?.mainClass(),
        args = step.config()?.args().orEmpty(),
        createdAt = times?.creationDateTime()?.toString(),
        startedAt = times?.startDateTime()?.toString(),
        endedAt = times?.endDateTime()?.toString(),
        failureReason = failure?.reason(),
        failureMessage = failure?.message(),
        failureLogFile = failure?.logFile(),
    )
}

// EMR refuses the request for the groups of a cluster with fleets, and the opposite.
private fun instances(emr: EmrClient, params: JsonNode): List<EmrInstances> {
    val cluster = cluster(emr, params)
    if (cluster.instanceCollectionType() == InstanceCollectionType.INSTANCE_FLEET) {
        return emr.listInstanceFleetsPaginator { it.clusterId(cluster.id()) }.flatMap { it.instanceFleets() }.map(::fleet)
    }
    return emr.listInstanceGroupsPaginator { it.clusterId(cluster.id()) }.flatMap { it.instanceGroups() }.map(::group)
}

private fun group(group: InstanceGroup) = EmrInstances(
    group.id(), group.name(), group.instanceGroupTypeAsString(), group.marketAsString(), listOfNotNull(group.instanceType()),
    group.requestedInstanceCount(), group.runningInstanceCount(), group.status()?.stateAsString(),
)

private fun fleet(fleet: InstanceFleet): EmrInstances {
    val onDemand = fleet.targetOnDemandCapacity() ?: 0
    val spot = fleet.targetSpotCapacity() ?: 0
    val markets = listOfNotNull(MarketType.ON_DEMAND.takeIf { onDemand > 0 }, MarketType.SPOT.takeIf { spot > 0 })
    return EmrInstances(
        fleet.id(), fleet.name(), fleet.instanceFleetTypeAsString(), markets.joinToString().ifEmpty { null },
        fleet.instanceTypeSpecifications().mapNotNull { it.instanceType() },
        onDemand + spot, (fleet.provisionedOnDemandCapacity() ?: 0) + (fleet.provisionedSpotCapacity() ?: 0),
        fleet.status()?.stateAsString(),
    )
}
