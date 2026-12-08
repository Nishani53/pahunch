# Setup, step by step

About 10 minutes of clicking, once. After that it updates itself every 3 months.

## 1. Make the repository

1. Go to https://github.com/new while signed in as Nishani53.
2. Name: `pahunch`. Choose **Public**.
3. Leave "Add a README" unticked. Click **Create repository**.

The site will be at **https://nareshkhanal.com.np/pahunch/**, next to Chautari Atlas.

## 2. Upload the code

1. Unzip `pahunch.zip` on your computer.
2. On the new repository page, click **uploading an existing file**.
3. Open the unzipped `pahunch` folder, select **everything inside it**, and drag it onto the page.
4. Click **Commit changes**.

## 3. Check the workflow file

Computers often hide folders whose names start with a dot, so the `.github` folder may not have uploaded.

1. On the repository page, look for a `.github` folder.
2. If it is missing: click **Add file → Create new file**. Type the name `.github/workflows/build.yml` (the slashes make the folders). Open `setup/build.yml` in the repository, copy all of it, paste it in, and click **Commit changes**.

## 4. Two settings

1. **Settings → Pages**: under "Build and deployment", set **Source** to **GitHub Actions**.
2. **Settings → Actions → General**: under "Workflow permissions", choose **Read and write permissions**, then **Save**.

## 5. Build the map

1. Open the **Actions** tab. If asked, click the green button to enable workflows.
2. Click **Build map** on the left, then **Run workflow**, then the green **Run workflow** button.
3. It takes about an hour. A green tick means it worked.
4. Open https://nareshkhanal.com.np/pahunch/

## If a run fails

Click the failed run, click the red step, and copy the last 30 or so lines of the log. Send them to Claude and it will give you the fix.
