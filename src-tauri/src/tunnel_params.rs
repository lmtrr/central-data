//! The parameters of a request that goes through SSH tunnels.

use crate::backend::loggable_error;
use crate::tunnel;
use serde_json::Value;

pub const PRIMARY_URL_KEYS: [&str; 2] = ["baseUrl", "url"];
const STANDBY_URL_KEY: &str = "standbyUrl";
const STANDBY_ERROR_KEY: &str = "standbyError";

pub struct SecondHost {
    pub url_key: &'static str,
    pub tunnel_kind: &'static str,
}

// Some services have data on more hosts. These hosts are behind the same SSH host as the main one.
pub const SECOND_HOSTS: [SecondHost; 7] = [
    // The second ResourceManager or NameNode of a cluster. One of the two is in standby.
    SecondHost { url_key: STANDBY_URL_KEY, tunnel_kind: tunnel::STANDBY_KIND },
    // HDFS file data comes from a DataNode.
    SecondHost { url_key: "dataNodeUrl", tunnel_kind: "datanode" },
    // The logs of a YARN container are on a NodeManager, and later on the JobHistory server.
    SecondHost { url_key: "nodeUrl", tunnel_kind: "node" },
    SecondHost { url_key: "historyUrl", tunnel_kind: "history" },
    // The logs of a Spark executor come from the master, or from the NodeManager and the JobHistory server of YARN.
    SecondHost { url_key: "masterUrl", tunnel_kind: "spark-master" },
    SecondHost { url_key: "nodeManagerUrl", tunnel_kind: "spark-node" },
    SecondHost { url_key: "jobHistoryUrl", tunnel_kind: "spark-history" },
];
const TUNNEL_HOSTS_KEY: &str = "tunnelHosts";
pub const ENDPOINT_KEY: &str = "endpoint";
const TUNNEL_PORT_KEY: &str = "tunnelPort";

fn rewrite_url_param(params: Value, key: &str, local_port: u16) -> Value {
    let Value::Object(mut map) = params else {
        return params;
    };
    let Some(Value::String(raw)) = map.get(key) else {
        return Value::Object(map);
    };
    let Ok(mut parsed) = url::Url::parse(raw) else {
        return Value::Object(map);
    };
    if parsed.set_host(Some("127.0.0.1")).is_err() || parsed.set_port(Some(local_port)).is_err() {
        return Value::Object(map);
    }
    let mut rewritten = parsed.to_string();
    if parsed.path() == "/" && !raw.ends_with('/') && rewritten.ends_with('/') {
        rewritten.pop();
    }
    map.insert(key.to_string(), Value::String(rewritten));
    Value::Object(map)
}

// The sidecar needs the real address for the Host header and for the name in the TLS certificate.
pub fn through_tunnel(params: Value, keys: &[&str], local_port: u16) -> Value {
    let authority = keys
        .iter()
        .find_map(|key| url::Url::parse(params.get(key)?.as_str()?).ok())
        .and_then(|url| {
            let host = url.host_str()?;
            Some(match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_string(),
            })
        });
    let mut params = keys
        .iter()
        .fold(params, |params, key| rewrite_url_param(params, key, local_port));
    if let Some(authority) = authority {
        params[TUNNEL_HOSTS_KEY][local_port.to_string()] = Value::String(authority);
    }
    params
}

// A request can work without the second server. Its URL must not stay, because the sidecar would connect without the tunnel.
pub fn without_failed_tunnel(mut params: Value, url_key: &str, error: String) -> Result<Value, String> {
    if url_key != STANDBY_URL_KEY {
        return Err(error);
    }
    log::warn!("cannot open the tunnel to the second server: {}", loggable_error(&error));
    if let Some(map) = params.as_object_mut() {
        map.remove(url_key);
        map.insert(STANDBY_ERROR_KEY.to_string(), Value::String(error));
    }
    Ok(params)
}

// The endpoint does not change, because the S3 signature, the Host header and the temporary links use it.
pub fn with_tunnel_port(mut params: Value, local_port: u16) -> Value {
    params[TUNNEL_PORT_KEY] = Value::from(local_port);
    params
}

// The host and port that a tunnel must reach for the first of the keys that is in the params.
pub fn tunnel_target(params: &Value, keys: &[&str]) -> Result<Option<(String, u16)>, String> {
    let Some(raw) = keys.iter().find_map(|key| params.get(key)?.as_str()) else {
        return Ok(None);
    };
    let parsed = url::Url::parse(raw).map_err(|e| format!("bad connection url: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "connection url has no host".to_string())?
        .to_string();
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "connection url has no port".to_string())?;
    Ok(Some((host, port)))
}

/// A connection test has a separate tunnel, so that it does not change the tunnel that the connection uses.
pub fn tunnel_owner<'a>(params: &'a Value, connection_id: &'a str) -> &'a str {
    params.pointer("/tunnel/id").and_then(Value::as_str).unwrap_or(connection_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn through_tunnel_replaces_host_and_port() {
        let params =
            through_tunnel(json!({"baseUrl": "http://spark.internal:18080"}), &PRIMARY_URL_KEYS, 51234);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:51234");
    }

    #[test]
    fn through_tunnel_keeps_scheme_and_path() {
        let params = through_tunnel(
            json!({"url": "https://example.com/zeppelin", "other": 1}),
            &PRIMARY_URL_KEYS,
            54444,
        );
        assert_eq!(params["url"], "https://127.0.0.1:54444/zeppelin");
        assert_eq!(params["tunnelHosts"]["54444"], "example.com");
        assert_eq!(params["other"], 1);
    }

    #[test]
    fn the_data_node_url_gets_its_own_tunnel_target_and_port() {
        let params = json!({
            "baseUrl": "http://namenode:9870",
            "dataNodeUrl": "http://datanode:9864",
        });
        assert_eq!(
            tunnel_target(&params, &PRIMARY_URL_KEYS).unwrap(),
            Some(("namenode".to_string(), 9870))
        );
        assert_eq!(
            tunnel_target(&params, &["dataNodeUrl"]).unwrap(),
            Some(("datanode".to_string(), 9864))
        );
        let params = through_tunnel(params, &PRIMARY_URL_KEYS, 50001);
        let params = through_tunnel(params, &["dataNodeUrl"], 50002);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:50001");
        assert_eq!(params["dataNodeUrl"], "http://127.0.0.1:50002");
        assert_eq!(
            params["tunnelHosts"],
            json!({"50001": "namenode:9870", "50002": "datanode:9864"})
        );
    }

    #[test]
    fn the_standby_url_gets_its_own_tunnel_target_and_port() {
        let standby = SECOND_HOSTS.iter().find(|host| host.tunnel_kind == "standby").unwrap();
        let params = json!({
            "baseUrl": "http://rm1:8088",
            "standbyUrl": "http://rm2:8088",
        });
        assert_eq!(
            tunnel_target(&params, &[standby.url_key]).unwrap(),
            Some(("rm2".to_string(), 8088))
        );
        let params = through_tunnel(params, &PRIMARY_URL_KEYS, 50001);
        let params = through_tunnel(params, &[standby.url_key], 50002);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:50001");
        assert_eq!(params["standbyUrl"], "http://127.0.0.1:50002");
        assert_eq!(
            params["tunnelHosts"],
            json!({"50001": "rm1:8088", "50002": "rm2:8088"})
        );
    }

    #[test]
    fn each_log_server_of_a_spark_connection_gets_its_own_tunnel() {
        let mut kinds = std::collections::HashSet::new();
        for url_key in ["masterUrl", "nodeManagerUrl", "jobHistoryUrl"] {
            let host = SECOND_HOSTS.iter().find(|host| host.url_key == url_key).expect(url_key);
            assert!(kinds.insert(host.tunnel_kind), "{url_key} shares its kind");
        }
    }

    #[test]
    fn only_a_failed_tunnel_of_the_standby_server_lets_the_request_continue() {
        let params = json!({"baseUrl": "http://127.0.0.1:50001", "standbyUrl": "http://rm2:8088"});
        let failed = |url_key| without_failed_tunnel(params.clone(), url_key, "no tunnel".into());
        assert_eq!(
            failed("standbyUrl").unwrap(),
            json!({"baseUrl": "http://127.0.0.1:50001", "standbyError": "no tunnel"})
        );
        assert_eq!(failed("dataNodeUrl").unwrap_err(), "no tunnel");
    }

    #[test]
    fn an_s3_endpoint_gets_a_tunnel_port_and_keeps_its_address() {
        let params = json!({"endpoint": "https://minio.internal", "bucket": "logs"});
        assert_eq!(tunnel_target(&params, &PRIMARY_URL_KEYS).unwrap(), None);
        assert_eq!(
            tunnel_target(&params, &[ENDPOINT_KEY]).unwrap(),
            Some(("minio.internal".to_string(), 443))
        );
        assert_eq!(
            with_tunnel_port(params, 50001),
            json!({"endpoint": "https://minio.internal", "bucket": "logs", "tunnelPort": 50001})
        );
    }

    #[test]
    fn a_connection_test_has_its_own_tunnel() {
        let params = json!({"tunnel": {"sshHost": "jump", "id": "test-1"}});
        assert_eq!(tunnel_owner(&params, "conn"), "test-1");
        assert_eq!(tunnel_owner(&json!({"tunnel": {"sshHost": "jump"}}), "conn"), "conn");
    }

    #[test]
    fn params_without_a_data_node_url_need_no_second_tunnel() {
        let params = json!({"baseUrl": "http://namenode:9870"});
        assert_eq!(tunnel_target(&params, &["dataNodeUrl"]).unwrap(), None);
    }

    #[test]
    fn through_tunnel_uses_explicit_port_when_given() {
        let params = through_tunnel(json!({"baseUrl": "http://h:4040/api/v1"}), &PRIMARY_URL_KEYS, 50001);
        assert_eq!(params["baseUrl"], "http://127.0.0.1:50001/api/v1");
    }
}
