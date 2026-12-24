//! Exact money arithmetic. Amounts are integers in minor units, rates are integers scaled by 10^12.
//! No floating point is used anywhere in a stored or calculated amount.
use crate::util::*;

pub const SCALE: i128 = 1_000_000_000_000;

/// Parse a plain decimal such as `1250.5` into an integer with `dec` decimal places.
fn parse_scaled(s: &str, dec: u32, strict: bool) -> R<i128> {
    let bad = || ed("INVALID_AMOUNT", s);
    let t = s.trim();
    let (neg, t) = t.strip_prefix('-').map_or((false, t), |r| (true, r));
    let (w, f) = t.split_once('.').unwrap_or((t, ""));
    if (w.is_empty() && f.is_empty()) || !w.chars().chain(f.chars()).all(|c| c.is_ascii_digit()) {
        return Err(bad());
    }
    let f_trim = f.trim_end_matches('0');
    if strict && f_trim.len() > dec as usize {
        return Err(ed("TOO_MANY_DECIMALS", s));
    }
    let mut frac: String = f.chars().take(dec as usize).collect();
    while frac.len() < dec as usize {
        frac.push('0');
    }
    let v: i128 = format!("{w}{frac}").parse().map_err(|_| bad())?;
    Ok(if neg { -v } else { v })
}

pub fn parse_minor(s: &str, dec: u32) -> R<i64> {
    let v = parse_scaled(s, dec, true)?;
    // 9e15 keeps every amount exactly representable in the interface as well.
    if v.abs() > 9_000_000_000_000_000 {
        return Err(ed("INVALID_AMOUNT", s));
    }
    Ok(v as i64)
}
pub fn parse_positive(s: &str, dec: u32) -> R<i64> {
    match parse_minor(s, dec)? {
        v if v > 0 => Ok(v),
        _ => Err(ed("AMOUNT_POSITIVE", s)),
    }
}
pub fn parse_rate(s: &str) -> R<i64> {
    let v = parse_scaled(s, 12, false).map_err(|_| ed("INVALID_RATE", s))?;
    if v <= 0 || v > 9_000_000 * SCALE {
        return Err(ed("INVALID_RATE", s));
    }
    Ok(v as i64)
}
/// 1/rate, used when the user enters a quote the other way round.
pub fn invert(rate: i64) -> R<i64> {
    let v = div_round(SCALE * SCALE, rate as i128);
    if v <= 0 || v > i64::MAX as i128 {
        return Err(e("INVALID_RATE"));
    }
    Ok(v as i64)
}
/// Round half away from zero.
pub fn div_round(a: i128, b: i128) -> i128 {
    let (q, r) = (a / b, a % b);
    if r.abs() * 2 >= b.abs() {
        q + a.signum() * b.signum()
    } else {
        q
    }
}
/// Convert minor units between currencies: `num/den` is the price of one `from` unit in `to` units.
pub fn convert(amt: i64, from_dec: u32, to_dec: u32, num: i64, den: i64) -> R<i64> {
    let over = || e("AMOUNT_OVERFLOW");
    let n = (amt as i128)
        .checked_mul(num as i128)
        .and_then(|x| x.checked_mul(10i128.pow(to_dec)))
        .ok_or_else(over)?;
    let d = (den as i128).checked_mul(10i128.pow(from_dec)).ok_or_else(over)?;
    i64::try_from(div_round(n, d)).map_err(|_| over())
}
pub fn to_decimal(v: i64, dec: u32) -> f64 {
    v as f64 / 10f64.powi(dec as i32)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parsing_is_exact() {
        assert_eq!(parse_minor("0.10", 2).unwrap() + parse_minor("0.20", 2).unwrap(), 30);
        assert_eq!(parse_minor("1250.5", 2).unwrap(), 125050);
        assert_eq!(parse_minor("-3", 0).unwrap(), -3);
        assert_eq!(parse_minor("1.234", 3).unwrap(), 1234);
        assert_eq!(parse_minor(".5", 2).unwrap(), 50);
        assert_eq!(parse_minor("1.500", 2).unwrap(), 150);
        for bad in ["", "abc", "1,000", "1.2.3", "1e5", "-", "1.234"] {
            assert!(parse_minor(bad, 2).is_err(), "{bad}");
        }
        assert!(parse_positive("0", 2).is_err());
    }
    #[test]
    fn conversion_rounds_half_away() {
        assert_eq!(div_round(5, 2), 3);
        assert_eq!(div_round(-5, 2), -3);
        assert_eq!(div_round(4, 3), 1);
        let r = parse_rate("3.75").unwrap();
        assert_eq!(convert(10_000, 2, 2, r, SCALE as i64).unwrap(), 37_500);
        // 0-decimal and 3-decimal currencies
        assert_eq!(convert(1000, 0, 2, parse_rate("0.0247").unwrap(), SCALE as i64).unwrap(), 2470);
        assert_eq!(convert(1000, 3, 2, parse_rate("12.2").unwrap(), SCALE as i64).unwrap(), 1220);
    }
    #[test]
    fn inverse_quotes() {
        let r = invert(parse_rate("4").unwrap()).unwrap();
        assert_eq!(r, parse_rate("0.25").unwrap());
    }
}
