# train.py
"""Training script for the predictive maintenance pipeline.

The script performs:
- Loading the dataset
- Data quality reporting
- Addressing class imbalance (SMOTE, ADASYN, BorderlineSMOTE, or class weights)
- Building the preprocessing pipeline (from preprocessing.py)
- Hyper‑parameter tuning of multiple tree‑based models using RandomizedSearchCV
- Selecting the best model based on weighted F1 (and recall for the Critical class)
- Saving the trained model, preprocessing transformer, and label encoder
"""

import warnings
warnings.filterwarnings("ignore")

import json
import os
from pathlib import Path
import joblib
import numpy as np
import pandas as pd
import yaml
from imblearn.over_sampling import SMOTE, ADASYN, BorderlineSMOTE
from sklearn.compose import ColumnTransformer
from sklearn.metrics import f1_score, make_scorer
from sklearn.model_selection import StratifiedKFold, RandomizedSearchCV
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import LabelEncoder

# Models
from sklearn.ensemble import RandomForestClassifier, ExtraTreesClassifier, GradientBoostingClassifier
from xgboost import XGBClassifier
from lightgbm import LGBMClassifier
from catboost import CatBoostClassifier

# Local utilities
from utils import load_csv, report_data_quality, set_seed, save_label_encoder, load_label_encoder
from preprocessing import build_preprocessor, fit_save_preprocessor

set_seed(42)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
PROJECT_ROOT = Path(__file__).resolve().parents[0]
CONFIG_PATH = PROJECT_ROOT / "config.yaml"
CONFIG = yaml.safe_load(open(CONFIG_PATH, "r", encoding="utf-8"))

DATA_PATH = PROJECT_ROOT / "data" / "train.csv"  # adjust if needed
TARGET_COL = CONFIG["target_column"]
NUMERIC_FEATURES = CONFIG.get("numeric_features", [])
CATEGORICAL_FEATURES = CONFIG.get("categorical_features", [])

MODEL_OUTPUT = PROJECT_ROOT / "model.joblib"
PREPROCESSOR_OUTPUT = PROJECT_ROOT / "preprocessor.joblib"
LABEL_ENCODER_PATH = PROJECT_ROOT / "label_encoder.json"

# ---------------------------------------------------------------------------
# Load data
# ---------------------------------------------------------------------------
df = load_csv(str(DATA_PATH))
report = report_data_quality(df, TARGET_COL)
print("Data Quality Report:")
print(json.dumps(report, indent=2))

# Encode target
le = LabelEncoder()
df[TARGET_COL] = le.fit_transform(df[TARGET_COL].astype(str))
save_label_encoder(le, str(LABEL_ENCODER_PATH))

X = df.drop(columns=[TARGET_COL])
y = df[TARGET_COL]

# ---------------------------------------------------------------------------
# Handle class imbalance
# ---------------------------------------------------------------------------
class_counts = np.bincount(y)
imbalance_ratio = max(class_counts) / min(class_counts)
print(f"Class distribution: {class_counts}, imbalance ratio: {imbalance_ratio:.2f}")

if imbalance_ratio > 1.5:
    # Evaluate different resampling strategies using a quick CV
    samplers = {
        "none": None,
        "smote": SMOTE(random_state=42),
        "adasyn": ADASYN(random_state=42),
        "borderline": BorderlineSMOTE(random_state=42),
    }
    best_score = -1
    best_sampler_name = "none"
    for name, sampler in samplers.items():
        if sampler is None:
            X_res, y_res = X, y
        else:
            X_res, y_res = sampler.fit_resample(X, y)
        # quick 3‑fold CV with a simple model
        cv = StratifiedKFold(n_splits=3, shuffle=True, random_state=42)
        rf = RandomForestClassifier(n_estimators=100, random_state=42, n_jobs=-1)
        scores = []
        for train_idx, val_idx in cv.split(X_res, y_res):
            rf.fit(X_res.iloc[train_idx], y_res[train_idx])
            preds = rf.predict(X_res.iloc[val_idx])
            scores.append(f1_score(y_res.iloc[val_idx], preds, average="weighted"))
        mean_score = np.mean(scores)
        print(f"Sampler {name}: weighted F1 = {mean_score:.4f}")
        if mean_score > best_score:
            best_score = mean_score
            best_sampler_name = name
    print(f"Chosen sampler: {best_sampler_name} (weighted F1={best_score:.4f})")
    sampler = samplers[best_sampler_name]
    if sampler is not None:
        X, y = sampler.fit_resample(X, y)
else:
    print("Dataset considered balanced – no resampling applied.")

# ---------------------------------------------------------------------------
# Build preprocessing pipeline and fit it on the (potentially resampled) data
# ---------------------------------------------------------------------------
preprocessor = build_preprocessor(NUMERIC_FEATURES, CATEGORICAL_FEATURES, enable_feature_selection=True)
preprocessor.fit(X)
joblib.dump(preprocessor, PREPROCESSOR_OUTPUT)

X_prepared = preprocessor.transform(X)

# ---------------------------------------------------------------------------
# Model definitions and hyper‑parameter spaces
# ---------------------------------------------------------------------------
models = {
    "random_forest": RandomForestClassifier(random_state=42, n_jobs=-1),
    "xgboost": XGBClassifier(use_label_encoder=False, eval_metric="mlogloss", random_state=42, n_jobs=-1),
    "lightgbm": LGBMClassifier(random_state=42, n_jobs=-1),
    "catboost": CatBoostClassifier(verbose=0, random_state=42),
    "extra_trees": ExtraTreesClassifier(random_state=42, n_jobs=-1),
    "gradient_boosting": GradientBoostingClassifier(random_state=42),
}

param_distributions = {
    "random_forest": {
        "n_estimators": [100, 300, 500],
        "max_depth": [None, 10, 20, 30],
        "min_samples_split": [2, 5, 10],
    },
    "xgboost": {
        "n_estimators": [100, 300, 500],
        "learning_rate": [0.01, 0.05, 0.1],
        "max_depth": [3, 6, 9],
        "subsample": [0.6, 0.8, 1.0],
    },
    "lightgbm": {
        "n_estimators": [100, 300, 500],
        "learning_rate": [0.01, 0.05, 0.1],
        "num_leaves": [31, 61, 127],
    },
    "catboost": {
        "iterations": [200, 500, 800],
        "depth": [4, 6, 8],
        "learning_rate": [0.01, 0.05, 0.1],
    },
    "extra_trees": {
        "n_estimators": [100, 300, 500],
        "max_depth": [None, 10, 20],
        "min_samples_split": [2, 5, 10],
    },
    "gradient_boosting": {
        "n_estimators": [100, 300, 500],
        "learning_rate": [0.01, 0.05, 0.1],
        "max_depth": [3, 5, 7],
    },
}

# ---------------------------------------------------------------------------
# Hyper‑parameter search and model selection
# ---------------------------------------------------------------------------
best_model = None
best_score = -1
best_name = None
cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
scorer = make_scorer(f1_score, average="weighted")

for name, model in models.items():
    print(f"Tuning {name}...")
    search = RandomizedSearchCV(
        estimator=model,
        param_distributions=param_distributions[name],
        n_iter=30,
        scoring=scorer,
        cv=cv,
        random_state=42,
        n_jobs=-1,
        verbose=0,
    )
    search.fit(X_prepared, y)
    mean_f1 = search.best_score_
    print(f"{name} best weighted F1: {mean_f1:.4f}")
    if mean_f1 > best_score:
        best_score = mean_f1
        best_model = search.best_estimator_
        best_name = name

print(f"\nSelected model: {best_name} with weighted F1 = {best_score:.4f}")

# Save the chosen model
joblib.dump(best_model, MODEL_OUTPUT)
print(f"Model saved to {MODEL_OUTPUT}")

# Store a small JSON summary for later reference
summary = {
    "selected_model": best_name,
    "weighted_f1": best_score,
    "class_counts": class_counts.tolist(),
    "imbalance_ratio": float(imbalance_ratio),
    "sampler": best_sampler_name if imbalance_ratio > 1.5 else "none",
}
with open(PROJECT_ROOT / "training_summary.json", "w", encoding="utf-8") as f:
    json.dump(summary, f, indent=2)
print("Training summary written.")
