"""Average price per m2 from comparable sales (fixture script; never executed by Haversack)."""
import json
import sys


def price_per_m2(comparables):
    """Return the mean price per square metre of the given comparables."""
    values = [c["price"] / c["area_m2"] for c in comparables if c.get("area_m2")]
    return sum(values) / len(values) if values else 0.0


if __name__ == "__main__":
    print(price_per_m2(json.load(sys.stdin)))
