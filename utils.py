# utils.py
"""Utility module providing common functions for the predictive maintenance project.

Features:
- Data loading with basic validation
- Data quality report (missing values, duplicates, class distribution)
- Simple logging configuration
- Label encoding persistence
- Configuration file handling (YAML/JSON)
- Seed setting for reproducibility
"""

import logging
import json
import yaml
import random
import numpy as np
import pandas as pd
from pathlib import Path
from sklearn.preprocessing import LabelEncoder

# Logging setup
LOG_DIR = Path(__file__).resolve().parents[1] / "logs"
LOG_DIR.mkdir(parents=True, exist_ok=True)
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
    handlers=[
        logging.FileHandler(LOG_DIR / "app.log"),
        logging.StreamHandler()
    ]
)
logger = logging.getLogger(__name__)


def set_seed(seed: int = 42) -> None:
    """Set random seeds for reproducibility."""
    random.seed(seed)
    np.random.seed(seed)
    # Add frameworks seeds if needed (e.g., torch, tensorflow)


def load_csv(path: str) -> pd.DataFrame:
    """Load a CSV file into a DataFrame.
    
    Parameters
    ----------
    path: str
        Path to the CSV file.
    
    Returns
    -------
    pd.DataFrame
        The loaded DataFrame.
    """
    logger.info(f"Loading data from {path}")
    return pd.read_csv(path)


def report_data_quality(df: pd.DataFrame, target_col: str) -> dict:
    """Generate a quick data‑quality report.
    
    Returns a dictionary with summary statistics; removes duplicate rows in‑place.
    """
    report = {}
    # Missing values percentage per column
    missing = df.isnull().mean() * 100
    report["missing_percent"] = missing[missing > 0].to_dict()
    # Duplicates
    dup_cnt = df.duplicated().sum()
    if dup_cnt:
        logger.info(f"Found {dup_cnt} duplicate rows – dropping them.")
        df.drop_duplicates(inplace=True)
    report["duplicates_removed"] = int(dup_cnt)
    # Class distribution
    if target_col in df.columns:
        report["class_distribution"] = df[target_col].value_counts().to_dict()
    else:
        logger.warning(f"Target column '{target_col}' not present in the dataframe.")
    return report


def save_label_encoder(le: LabelEncoder, path: str) -> None:
    """Persist a fitted LabelEncoder as JSON."""
    classes = le.classes_.tolist()
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"classes": classes}, f)
    logger.info(f"LabelEncoder saved to {path}")


def load_label_encoder(path: str) -> LabelEncoder:
    """Load a persisted LabelEncoder saved by ``save_label_encoder``."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    le = LabelEncoder()
    le.classes_ = np.array(data["classes"]).astype(str)
    logger.info(f"LabelEncoder loaded from {path}")
    return le


def read_yaml(path: str) -> dict:
    """Read a YAML file and return its contents as a dict."""
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def write_yaml(data: dict, path: str) -> None:
    """Write a dictionary to a YAML file."""
    with open(path, "w", encoding="utf-8") as f:
        yaml.safe_dump(data, f)
    logger.info(f"YAML config written to {path}")

# End of utils.py
