// qlueprint: a socket supplied by the caller instead of one dialled from `host` and `port`.
use std::fmt;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::Arc;

use tokio::net::TcpStream;

type Dial = dyn Fn(String, u16) -> Pin<Box<dyn Future<Output = io::Result<TcpStream>> + Send>> + Send + Sync;

/// Opens the TCP connection to `host:port` (an SSH tunnel's, say). `host` stays the real server name,
/// so the TLS certificate is still checked against it.
#[derive(Clone)]
pub struct Dialer(Arc<Dial>);

impl Dialer {
    pub fn new<F, Fut>(dial: F) -> Self
    where
        F: Fn(String, u16) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = io::Result<TcpStream>> + Send + 'static,
    {
        Self(Arc::new(move |host, port| Box::pin(dial(host, port))))
    }

    pub(crate) async fn dial(&self, host: &str, port: u16) -> io::Result<TcpStream> {
        (self.0)(host.to_owned(), port).await
    }
}

impl fmt::Debug for Dialer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Dialer")
    }
}
