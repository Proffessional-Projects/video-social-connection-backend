import axios from 'axios';

const API_URL = process.env.API_URL || 'https://api.vids.so';
const JOB_ID = process.argv[2];

async function checkJobStatus() {
  try {
    // Login
    const loginResponse = await axios.post(`${API_URL}/auth/login`, {
      emailOrUsername: 'manzar1',
      password: 'Manzar123!',
    });
    const accessToken = loginResponse.data.data.token;

    // Get job status
    const response = await axios.get(`${API_URL}/jobs/${JOB_ID}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    console.log('\n📊 Job Status:');
    console.log(JSON.stringify(response.data.data, null, 2));
  } catch (error: any) {
    console.error('Error:', error.response?.data || error.message);
  }
}

checkJobStatus();
