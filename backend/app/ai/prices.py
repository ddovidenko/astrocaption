"""What Claude costs: the price table shipped with the app (#385).

The Models API carries no prices, so the table is a file (``prices.json``) rebuilt from
Anthropic's pricing page by ``make ai-prices`` and compared with it weekly by
``make ai-prices-check``. It is read once, here, when the app starts; how it is read and
priced is ``price_table``.
"""

from __future__ import annotations

from .price_table import (
    PRICES_PATH,
    ModelPrice,
    PriceTable,
    PriceTableError,
    Rates,
    Usage,
    load_table,
    table_from,
)

__all__ = [
    "PRICES_PATH",
    "TABLE",
    "ModelPrice",
    "PriceTable",
    "PriceTableError",
    "Rates",
    "Usage",
    "load_table",
    "table_from",
]

TABLE = load_table()
