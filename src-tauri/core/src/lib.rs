//! Personal Life OS core engine. Everything the user interface can do goes through [`App::call`].
pub mod api;
pub mod backup;
pub mod crypto;
pub mod db;
pub mod entities;
pub mod finance;
pub mod font;
pub mod life;
pub mod link;
pub mod money;
pub mod reports;
pub mod selfupdate;
pub mod util;

pub use api::App;
pub use crypto::{Kdf, SecretStore};
pub use util::{E, R};
