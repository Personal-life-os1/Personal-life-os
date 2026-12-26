use plos_core::{App, Kdf, SecretStore, R};
use std::{fs, path::PathBuf, sync::Arc};

/// Plain-file secret store. Acceptable only because this binary is a test tool.
struct FileStore(PathBuf);
impl SecretStore for FileStore {
    fn get(&self, n: &str) -> R<Option<String>> { Ok(fs::read_to_string(self.0.join(n)).ok()) }
    fn set(&self, n: &str, v: &str) -> R<()> { fs::create_dir_all(&self.0)?; Ok(fs::write(self.0.join(n), v)?) }
    fn delete(&self, n: &str) -> R<()> { let _ = fs::remove_file(self.0.join(n)); Ok(()) }
}
fn main() {
    let dir = PathBuf::from(std::env::args().nth(1).expect("usage: plos-devbridge <data-dir> [port]"));
    let port = std::env::args().nth(2).unwrap_or("1421".into());
    let link = std::env::args().nth(3).and_then(|x| x.parse().ok()).unwrap_or(47999);
    let app = Arc::new(App::new(dir.clone(), Box::new(FileStore(dir.join("dev-secrets"))), Kdf { mem_kib: 1024, passes: 1 }).with_port(link));
    app.serve();
    let s = tiny_http::Server::http(format!("127.0.0.1:{port}")).unwrap();
    println!("ready on {port}");
    for mut q in s.incoming_requests() {
        let mut b = String::new();
        let _ = q.as_reader().read_to_string(&mut b);
        let v: serde_json::Value = serde_json::from_str(&b).unwrap_or_default();
        let (code, out) = match app.call(v["cmd"].as_str().unwrap_or(""), &v["args"]) {
            Ok(x) => (200, x),
            Err(x) => (400, x.json()),
        };
        let _ = q.respond(tiny_http::Response::from_string(out.to_string()).with_status_code(code)
            .with_header("Content-Type: application/json; charset=utf-8".parse::<tiny_http::Header>().unwrap()));
    }
}
