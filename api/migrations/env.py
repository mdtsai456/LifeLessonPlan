import os

from alembic import context
from sqlalchemy import create_engine

# 資料表模型於第 5 號 Issue 加入後，改為模型的 metadata。
target_metadata = None

engine = create_engine(f"sqlite:///{os.environ.get('DATABASE_PATH', 'app.db')}")
with engine.connect() as connection:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()
