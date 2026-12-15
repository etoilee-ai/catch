//! One definition supplies dispatch, strict argument decoding and contract-test metadata.

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::reads::{Engine, ReadError};

pub struct Method {
    pub name: &'static str,
    #[cfg(test)]
    pub fields: &'static [&'static str],
    pub call: fn(&Engine, &Value) -> Result<Value, ReadError>,
}

pub fn dispatch(
    methods: &[Method],
    engine: &Engine,
    method: &str,
    args: &Value,
) -> Option<Result<Value, ReadError>> {
    methods.iter().find(|entry| entry.name == method).map(|entry| (entry.call)(engine, args))
}

pub fn parse<T: DeserializeOwned>(args: &Value) -> Result<T, ReadError> {
    T::deserialize(args).map_err(|err| super::reads::bad_request(err.to_string()))
}

macro_rules! methods {
    ($engine:ident; $( $name:literal => $args:ident { $( $field:ident: $ty:ty ),* $(,)? } $body:block ),* $(,)?) => {
        pub const METHODS: &[$crate::methods::Method] = &[
            $( $crate::methods::Method {
                name: $name,
                #[cfg(test)]
                fields: &[$(stringify!($field)),*],
                call: |$engine, value| {
                    #[derive(serde::Deserialize)]
                    #[serde(deny_unknown_fields, rename_all = "camelCase")]
                    struct $args { $( $field: $ty ),* }
                    let $args { $( $field ),* } = $crate::methods::parse(value)?;
                    $body
                },
            } ),*
        ];
    };
}

pub(crate) use methods;
