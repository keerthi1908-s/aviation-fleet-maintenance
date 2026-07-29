# preprocessing.py
"""Preprocessing pipeline for the predictive maintenance project.

Defines a scikit‑learn ColumnTransformer that handles:
- Missing value imputation
- Numeric scaling
- Categorical one‑hot encoding
- Optional feature selection using LightGBM importance

The fitted pipeline is saved as ``preprocessor.joblib`` and loaded during inference.
"""

from pathlib import Path
import joblib
from sklearn.compose import ColumnTransformer
from sklearn.pipeline import Pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.feature_selection import SelectFromModel
from lightgbm import LGBMClassifier


def build_preprocessor(numeric_features, categorical_features, enable_feature_selection=True):
    """Create a preprocessing pipeline.

    Parameters
    ----------
    numeric_features : list of str
        Names of numeric columns.
    categorical_features : list of str
        Names of categorical columns.
    enable_feature_selection : bool, default True
        If True, a LightGBM based ``SelectFromModel`` step is appended.
    """
    numeric_pipe = Pipeline([
        ("imputer", SimpleImputer(strategy="median")),
        ("scaler", StandardScaler()),
    ])

    categorical_pipe = Pipeline([
        ("imputer", SimpleImputer(strategy="most_frequent")),
        ("onehot", OneHotEncoder(handle_unknown="ignore")),
    ])

    transformer = ColumnTransformer([
        ("num", numeric_pipe, numeric_features),
        ("cat", categorical_pipe, categorical_features),
    ])

    if enable_feature_selection:
        selector = SelectFromModel(LGBMClassifier(n_estimators=20, random_state=42), prefit=False)
        full_pipe = Pipeline([
            ("preprocess", transformer),
            ("select", selector),
        ])
        return full_pipe
    else:
        return transformer


def fit_save_preprocessor(df, target_column, numeric_features, categorical_features, save_path=Path("preprocessor.joblib")):
    """Fit the pipeline on training data and persist it.

    Parameters
    ----------
    df : pd.DataFrame
        Training dataframe including the target column.
    target_column : str
        Name of the label column.
    numeric_features, categorical_features : list
        Feature lists.
    save_path : Path, optional
        Destination for the serialized pipeline.
    """
    X = df.drop(columns=[target_column])
    pipeline = build_preprocessor(numeric_features, categorical_features, enable_feature_selection=True)
    pipeline.fit(X)
    joblib.dump(pipeline, save_path)
    return pipeline

if __name__ == "__main__":
    # Simple sanity check – this module can be run directly.
    import pandas as pd
    from utils import load_csv, report_data_quality
    import yaml

    cfg = yaml.safe_load(open(Path(__file__).with_name("config.yaml"), "r", encoding="utf-8"))
    df = load_csv("data/train.csv")
    report = report_data_quality(df, cfg["target_column"])
    print("Data quality report:", report)
    fit_save_preprocessor(df, cfg["target_column"], cfg["numeric_features"], cfg["categorical_features"])
    print("Preprocessor fitted and saved.")
